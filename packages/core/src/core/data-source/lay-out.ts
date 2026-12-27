// Puts flat rows in the order of a tree or of groups, and gives each its `depth`.
//
//   layOutByParentKey(accounts, "parent_id")
//
//     Cash, in Assets        Assets         depth 0
//     Assets            ->     Cash         depth 1
//     Sales                  Sales          depth 0
//
//   layOutByGroups(orders, [status])
//
//     1, Open                Open (2)       depth 0, a heading that is added
//     2, Shipped               1            depth 1
//     3, Open           ->     3            depth 1
//                            Shipped (1)    depth 0
//                              2            depth 1
//
// A host calls one of these as the last step of its `fetch`, after it has filtered
// and sorted. `docs/data-sources.md` says why it is last, and when to report a save.

import { NodeArrangement, NodeTable } from "../node-table";
import {
  depthOf,
  formatRowKey,
  isEmptyCellValue,
  type ColId,
  type ColumnAggregate,
  type ColumnGroupBehavior,
  type RowKey,
  type RowNode,
} from "../shared";
import { totalsOf } from "./group-totals";
import type { FetchAnswer } from "./types";

/**
 * The rows of a tree: each one after its parent, one deeper. `parentKeyField` is the
 * field of `values` that has the parent's row key. A row with no parent among `nodes`
 * goes to the top. Rows with the same parent keep the order they came in.
 *
 * Throws when rows are under one another in a loop.
 */
export function layOutByParentKey(nodes: FetchAnswer["nodes"], parentKeyField: string): readonly RowNode[] {
  const rows = listOf(nodes);
  const rowKeys = new Set<RowKey>();
  for (const row of rows) rowKeys.add(row.rowKey);
  // Rows whose parent is not among `rows` are kept under null: they go to the top. A parent
  // key may be a number in `values`.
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
    // Removing each parent as its rows are placed leaves only cycles (and rows under them) at the end.
    unplacedByParentKey.delete(parentKey);
    for (const row of children) {
      laidOut.push(withDepth(row, depth));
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

/** What `layOutByGroups` reads of a column. A grid's `ColumnSchema` has it all. */
export type GroupColumn = {
  readonly id: ColId;
  readonly compare?: (a: unknown, b: unknown) => number;
  readonly group?: ColumnGroupBehavior;
  readonly aggregate?: ColumnAggregate;
};

/**
 * The rows in groups, by the values of the columns `groupBy`, the outermost first.
 * Each group is a heading row and then its rows, or the groups of the next column.
 * A heading has the number of rows, and the totals of those `columns` that have an
 * `aggregate`. Rows with no value come last, under "(Blank)".
 *
 * Throws when a value cannot be a group key, or when a column with `min` or `max` has
 * no `compare`.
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
      // No column is left to group by.
      for (const row of rows) laidOut.push(withDepth(row, depth));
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

type GroupKey = string | number | boolean | bigint | null;

/** The key of the group that `node` goes in, or null for the blank one. */
function groupKeyOf({ id, group }: GroupColumn, node: RowNode): GroupKey {
  const value = node.values[id];
  const key = group?.getKey ? group.getKey(value) : value;
  if (isEmptyCellValue(key)) return null;
  if (typeof key === "string" || typeof key === "number" || typeof key === "boolean" || typeof key === "bigint") {
    return key;
  }
  // Two equal dates are two objects, and would make two groups.
  const what = typeof key === "object" && key !== null ? (key.constructor?.name ?? "bare object") : typeof key;
  throw new Error(
    `Column "${id}": a group key must be a string, number, boolean or bigint, not a ${what}; give the column a \`group.getKey\` that returns one.`,
  );
}

/**
 * The groups in order, each a key and its nodes. The blank group is last. With nothing
 * to compare keys by, they stay in the order they came.
 */
function inGroupOrder(
  { compare, group }: GroupColumn,
  nodesByKey: ReadonlyMap<GroupKey, readonly RowNode[]>,
): readonly (readonly [key: GroupKey, nodes: readonly RowNode[]])[] {
  // With `getKey` the keys are not values of the column, so the column's own `compare` cannot order them.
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
 * A heading's row key, made of the keys of its group and of the groups around it. It
 * is the same in each answer, so the heading stays collapsed. A key that is not text
 * is written with its type, so that 1 and "1" differ.
 */
function groupHeaderRowKey(keys: readonly GroupKey[]): RowKey {
  return JSON.stringify(keys.map((key) => (key === null || typeof key === "string" ? key : [typeof key, String(key)])));
}

/** The nodes of each key, in the order they came. */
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

function listOf(nodes: FetchAnswer["nodes"]): readonly RowNode[] {
  if (NodeTable.is(nodes) || NodeArrangement.is(nodes)) {
    const list: RowNode[] = [];
    NodeTable.scan(nodes, (batch) => {
      list.push(...batch);
    });
    return list;
  }
  return nodes;
}

/** The last copy that `withDepth` made of each node. */
const copiesWithDepth = new WeakMap<RowNode, RowNode>();

/**
 * `node` with `depth`. The same node at the same depth gives the same copy. To the
 * grid another object is a changed row, so with new copies each time a save of one
 * cell would draw every row again.
 */
function withDepth(node: RowNode, depth: number): RowNode {
  if (depthOf(node) === depth) return node;
  const lastCopy = copiesWithDepth.get(node);
  if (lastCopy?.depth === depth) return lastCopy;
  const copy = { ...node, depth };
  copiesWithDepth.set(node, copy);
  return copy;
}
