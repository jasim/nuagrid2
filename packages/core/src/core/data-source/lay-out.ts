// Pure row layout helpers for the last steps of `DataSource.fetch`. Two order
// flat rows into a tree or grouped outline and assign `depth` to each `RowNode`,
// one cuts a page out of a list, and one adds a total below the rows.
//
//   layOutByParentKey(accounts, "parent_id")
//
//     Cash (parent: Assets)     Assets         depth 0
//     Assets                ->    Cash         depth 1
//     Sales                     Sales          depth 0
//
//   layOutByGroups(orders, [status])
//
//     1, Open                   Open (2)       depth 0, generated group-header
//     2, Shipped                  1            depth 1
//     3, Open               ->    3            depth 1
//                               Shipped (1)    depth 0
//                                 2            depth 1
//
//   appendTotalRow(lines, columns, { rowKey: "total", levelName: "lines", values: { item: "Total" } })
//
//     Kettle, 10                Kettle, 10
//     Grinder, 20           ->  Grinder, 20
//                               Total, 30      depth 0, generated summary
//
//   cutPage(orders, { number: 2 }, 2)
//
//     1                         3
//     2                     ->  4              page { number: 2, isLast: false, pageCount: 3 }
//     3
//     4
//     5
//
// Call these after filtering and sorting, and `appendTotalRow` last of all. If
// you filter rows after layout, removing a parent row leaves its descendants
// under the preceding row, and a total that goes through a layout is laid out as
// one of the rows. Also remember to report the level via `subscribeRowsChanged`
// after any save that can move a row or change a total, because the grid does
// not track parent keys or recompute aggregates.

import { NodeArrangement, NodeTable } from "../node-table";
import {
  capabilitiesFor,
  depthOf,
  formatRowKey,
  isEmptyCellValue,
  rowKindOf,
  type ColId,
  type ColumnAggregate,
  type ColumnGroupBehavior,
  type PageAnswer,
  type PageRequest,
  type RowKey,
  type RowNode,
} from "../shared";
import { totalsOf } from "./group-totals";
import type { FetchAnswer } from "./types";

/**
 * Orders flat `nodes` into a tree by placing each row immediately after its
 * parent at `parent.depth + 1`. Reads each row's parent key from
 * `row.values[parentKeyField]` (converted via `String` so numeric IDs match
 * string row keys). Rows whose parent key is empty or absent from `nodes` are
 * placed at depth `0`, and siblings keep their input order. Reuses cached node
 * copies when a node's depth has not changed so unchanged rows keep their
 * object identity across fetches.
 *
 * Throws if any rows form a parent cycle (or descend from one).
 */
export function layOutByParentKey(nodes: FetchAnswer["nodes"], parentKeyField: string): readonly RowNode[] {
  const rows = listOf(nodes);
  const rowKeys = new Set<RowKey>();
  for (const row of rows) rowKeys.add(row.rowKey);
  // Group rows with an empty or missing parent key under `null` so they are placed at depth 0.
  const unplacedByParentKey = groupNodes(rows, (row) => {
    const value = row.values[parentKeyField];
    if (isEmptyCellValue(value)) return null;
    const parentKey = String(value);
    return rowKeys.has(parentKey) ? parentKey : null;
  });

  const laidOut: RowNode[] = [];
  function placeRowsUnder(parentKey: RowKey | null, depth: number): void {
    const children = unplacedByParentKey.get(parentKey);
    if (children === undefined) return;
    // Delete each parent entry as it is visited so any entries left at the end belong to cycles.
    unplacedByParentKey.delete(parentKey);
    for (const row of children) {
      laidOut.push(setNodeDepthReusingCopy(row, depth));
      placeRowsUnder(row.rowKey, depth + 1);
    }
  }
  placeRowsUnder(null, 0);

  for (const rowsInLoop of unplacedByParentKey.values()) {
    const field = JSON.stringify(parentKeyField);
    throw new Error(`rows are under one another in a loop, by ${field}${formatRowKey(rowsInLoop[0].rowKey)}`);
  }
  return laidOut;
}

/** Subset of `ColumnSchema` fields read by `layOutByGroups` and `appendTotalRow`. */
export type GroupColumn = {
  readonly id: ColId;
  readonly compare?: (a: unknown, b: unknown) => number;
  readonly group?: ColumnGroupBehavior;
  readonly aggregate?: ColumnAggregate;
  /** Read by `appendTotalRow`, which leaves out the value of a row that has rows under it. */
  readonly isRolledUp?: boolean;
};

/**
 * Groups `nodes` by each column in `groupBy` from outermost to innermost and
 * inserts a `"group-header"` row before each group's members (or nested
 * subgroups). Each header row carries the member count, the group key and
 * label, and aggregate values for every column in `columns` that defines
 * `aggregate`. Rows with an empty group key are placed last under `"(Blank)"`.
 * When `groupBy` is empty, returns the rows at depth `0` with no headers.
 *
 * Groups are ordered by `column.group.compare`, falling back to
 * `column.compare` only when `column.group.getKey` is omitted, and without a
 * comparator, groups stay in first-seen input order.
 *
 * Throws if a group key is not a `string`, `number`, `boolean`, or `bigint`
 * (excluding empty values), or if a column in `columns` uses `"min"` or `"max"`
 * without `compare`.
 */
export function layOutByGroups(
  nodes: FetchAnswer["nodes"],
  groupBy: readonly GroupColumn[],
  columns: readonly GroupColumn[] = [],
): readonly RowNode[] {
  const laidOut: RowNode[] = [];
  function addRows(rows: readonly RowNode[], keysAbove: readonly GroupKey[]): void {
    const depth = keysAbove.length;
    if (depth === groupBy.length) {
      for (const row of rows) laidOut.push(setNodeDepthReusingCopy(row, depth));
      return;
    }
    const column = groupBy[depth];
    const nodesByKey = groupNodes(rows, (row) => groupKeyOf(column, row));
    for (const [key, nodesInGroup] of inGroupOrder(column, nodesByKey)) {
      const keys = [...keysAbove, key];
      laidOut.push({
        rowKey: groupHeaderRowKey(keys),
        levelName: nodesInGroup[0].levelName,
        depth,
        kind: "group-header",
        values: totalsOf(nodesInGroup, columns),
        group: { colId: column.id, key, label: groupLabel(column, key), count: nodesInGroup.length },
      });
      addRows(nodesInGroup, keys);
    }
  }
  addRows(listOf(nodes), []);
  return laidOut;
}

/**
 * Returns `nodes` followed by one `"summary"` row at depth `0` with their
 * totals: the aggregate value of every column in `columns` that defines
 * `aggregate`. The values of `totalRow`, such as its label, are used in place of
 * a total for the same column.
 *
 * Counts each row's own value once. A `"group-header"` or `"summary"` row holds
 * a total of other rows, so it is left out. In a column that `isRolledUp`, so is a
 * row that has rows under it, because its value already includes theirs. The
 * average and the count of such a column are therefore those of its innermost rows.
 *
 * Throws if a column in `columns` uses `"min"` or `"max"` without `compare`.
 */
export function appendTotalRow(
  nodes: FetchAnswer["nodes"],
  columns: readonly GroupColumn[],
  totalRow: Pick<RowNode, "rowKey" | "levelName" | "values" | "variant">,
): readonly RowNode[] {
  const rows = listOf(nodes);
  const isOwn = (row: RowNode) => capabilitiesFor(rowKindOf(row)).summing === "own";
  const hasRowsUnder = (row: RowNode, index: number) =>
    index + 1 < rows.length && depthOf(rows[index + 1]) > depthOf(row);

  const rowsWithOwnValues = rows.filter(isOwn);
  const innermostRows = rows.filter((row, index) => isOwn(row) && !hasRowsUnder(row, index));
  const rolledUpColumns = columns.filter((column) => column.isRolledUp);
  const otherColumns = columns.filter((column) => !column.isRolledUp);
  const totals = { ...totalsOf(rowsWithOwnValues, otherColumns), ...totalsOf(innermostRows, rolledUpColumns) };
  return [...rows, { ...totalRow, kind: "summary", values: { ...totals, ...totalRow.values } }];
}

/**
 * Returns the rows of `page` when `nodes` are cut into pages of `pageSize` rows,
 * and says which page they are. Reads only the rows of that page.
 *
 * A page beyond the last is empty and has `isLast: true`. A list with no rows
 * has one page, which is empty.
 *
 * Every row counts towards `pageSize`, so cut the page before `appendTotalRow`
 * and before any layout that adds headings.
 */
export function cutPage(
  nodes: FetchAnswer["nodes"],
  { number }: PageRequest,
  pageSize: number,
): { readonly nodes: readonly RowNode[]; readonly page: PageAnswer } {
  const pageCount = Math.max(1, Math.ceil(countOf(nodes) / pageSize));
  return {
    nodes: listOf(nodes, (number - 1) * pageSize, number * pageSize),
    page: { number, isLast: number >= pageCount, pageCount },
  };
}

type GroupKey = string | number | boolean | bigint | null;

/** Extracts the group key for `node` under `column`, returning `null` for empty values. */
function groupKeyOf({ id, group }: GroupColumn, node: RowNode): GroupKey {
  const value = node.values[id];
  const key = group?.getKey ? group.getKey(value) : value;
  if (isEmptyCellValue(key)) return null;
  if (typeof key === "string" || typeof key === "number" || typeof key === "boolean" || typeof key === "bigint") {
    return key;
  }
  // Reject objects (such as two distinct `Date` instances with equal timestamps) because `Map` groups them by reference.
  const what = typeof key === "object" && key !== null ? (key.constructor?.name ?? "bare object") : typeof key;
  throw new Error(
    `Column "${id}": a group key must be a string, number, boolean or bigint, not a ${what}; give the column a \`group.getKey\` that returns one.`,
  );
}

/** Sorts group entries for `column` with the `null` (blank) group always last. */
function inGroupOrder(
  { compare, group }: GroupColumn,
  nodesByKey: ReadonlyMap<GroupKey, readonly RowNode[]>,
): readonly (readonly [key: GroupKey, nodes: readonly RowNode[]])[] {
  // Skip `column.compare` when `group.getKey` is set because extracted keys may not match the column's value type.
  const compareKeys = group?.compare ?? (group?.getKey ? undefined : compare);
  return [...nodesByKey].sort(([a], [b]) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return compareKeys ? compareKeys(a, b) : 0;
  });
}

function groupLabel({ group }: GroupColumn, key: GroupKey): string {
  if (key === null) return "(Blank)";
  return group?.formatLabel ? group.formatLabel(key) : String(key);
}

/**
 * Builds a deterministic `RowKey` from the path of ancestor group keys so a
 * group header keeps its collapse state across fetches. Non-string keys include
 * their type tag so `1` and `"1"` produce distinct keys.
 */
function groupHeaderRowKey(keys: readonly GroupKey[]): RowKey {
  return JSON.stringify(keys.map((key) => (key === null || typeof key === "string" ? key : [typeof key, String(key)])));
}

/** Groups `nodes` by `keyOf(node)` while preserving input order within each group. */
function groupNodes<Key>(nodes: readonly RowNode[], keyOf: (node: RowNode) => Key): Map<Key, RowNode[]> {
  const nodesByKey = new Map<Key, RowNode[]>();
  for (const node of nodes) {
    const key = keyOf(node);
    const nodesOfKey = nodesByKey.get(key);
    if (nodesOfKey) nodesOfKey.push(node);
    else nodesByKey.set(key, [node]);
  }
  return nodesByKey;
}

function countOf(nodes: FetchAnswer["nodes"]): number {
  return NodeTable.is(nodes) || NodeArrangement.is(nodes) ? NodeTable.count(nodes) : nodes.length;
}

/** Lists the nodes at the positions from `from` up to `to`, or every node. */
function listOf(nodes: FetchAnswer["nodes"], from = 0, to = countOf(nodes)): readonly RowNode[] {
  if (NodeTable.is(nodes) || NodeArrangement.is(nodes)) {
    const list: RowNode[] = [];
    NodeTable.scan(nodes, (batch) => void list.push(...batch), from, to);
    return list;
  }
  return nodes.slice(from, to);
}

const copiesWithDepth = new WeakMap<RowNode, RowNode>();

/**
 * Returns `node` with `depth`, caching the last copy per source node. The grid
 * treats a new `RowNode` reference as a changed row, so reusing the cached copy
 * prevents a single-cell edit from re-rendering every laid-out row.
 */
function setNodeDepthReusingCopy(node: RowNode, depth: number): RowNode {
  if (depthOf(node) === depth) return node;
  const lastCopy = copiesWithDepth.get(node);
  if (lastCopy?.depth === depth) return lastCopy;
  const copy = { ...node, depth };
  copiesWithDepth.set(node, copy);
  return copy;
}
