// Lays out the flat rows of a level as an outline: in the order they are listed,
// each with its `depth`. Who is under whom is for the data source to say
// (`RowNode.depth`), and most hold it as a value of each row: the key of a parent
// for a tree, and for groups the value they share. So this is the last step of a
// host's `fetch`, whatever the rows come from:
//
//   fetch: ({ path }) => ({ nodes: layOutByParentKey(rowsAt(path), "parent_id") })
//   fetch: ({ path }) => ({ nodes: layOutByGroups(rowsAt(path), [statusColumn], columns) })
//
// These have one level. A `fetch` is asked for the rows of every level, so where
// there are more, lay out only those that are a tree or in groups: the lines of an
// order have no status, and would come under a heading "(Blank)".
//
// Filter and sort first, and lay out last. Rows that stand together keep the order
// they came in, but a row filtered out of laid-out rows leaves those that were
// under it under the row before, which the grid cannot see is wrong.
//
// A save can move a row, and only the data source knows it. So it reports the
// level as changed (`DataSource.subscribeRowsChanged`) after each save it makes
// there, but for one it knows changed nothing of the layout, and the grid fetches
// the level again. Without the report a row stays where it was until a refresh.
//
// The same node at the same depth comes back as the same object, so the grid does
// not draw it again. Nothing else is kept: rows are laid out again for each
// answer, at a cost of as much as there are rows.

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
import type { FetchAnswer } from "./types";

/**
 * The rows of a tree: each under the row whose key its value in `parentKeyField`
 * is, one further in. The field need not be a column, and a number names the key
 * it is written as. A row that names no parent, or one that is not among `nodes`,
 * as when a filter left it out, stands at the top. The rules at the top of this
 * file hold for it.
 *
 * Throws, naming a row, when rows are under one another in a loop. In a `fetch`
 * that fails the fetch: the level shows the error and keeps the rows it had.
 */
export function layOutByParentKey(nodes: FetchAnswer["nodes"], parentKeyField: string): readonly RowNode[] {
  const flatNodes = listOf(nodes);
  const rowKeys = new Set(flatNodes.map(({ rowKey }) => rowKey));
  const nodesAtTop: RowNode[] = [];
  /** The rows that are not laid out yet, by the key of the row they are under. */
  const nodesByParentKey = new Map<RowKey, RowNode[]>();
  for (const node of flatNodes) {
    const value = node.values[parentKeyField];
    const parentKey = isEmptyCellValue(value) ? undefined : String(value);
    if (parentKey === undefined || !rowKeys.has(parentKey)) {
      nodesAtTop.push(node);
      continue;
    }
    const siblings = nodesByParentKey.get(parentKey);
    if (siblings) siblings.push(node);
    else nodesByParentKey.set(parentKey, [node]);
  }

  const laidOut: RowNode[] = [];
  function layOut(siblings: readonly RowNode[], depth: number): void {
    for (const node of siblings) {
      laidOut.push(nodeAtDepth(node, depth));
      const nodesUnder = nodesByParentKey.get(node.rowKey);
      if (nodesUnder === undefined) continue;
      nodesByParentKey.delete(node.rowKey);
      layOut(nodesUnder, depth + 1);
    }
  }
  layOut(nodesAtTop, 0);

  // Rows that the top does not lead to are in a loop, or under one.
  const [notReached] = nodesByParentKey.values();
  if (notReached !== undefined) {
    const { rowKey } = notReached[0];
    throw new Error(
      `rows are under one another in a loop, by ${JSON.stringify(parentKeyField)}${formatRowKey(rowKey)}`,
    );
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
 * The rows in groups, by the values of the columns `groupBy`, the outermost
 * first: for each group a heading, a row of kind `group-header`, and under it its
 * rows, or the groups of the next column. With no column to group by, the rows
 * come back as a flat list. The rules at the top of this file hold for it, and a
 * save also changes the layout when it changes a value that a heading totals.
 *
 * A heading counts the rows of its group, and totals the values of those of
 * `columns` that have an `aggregate`. Pass the level's columns: the others are
 * passed over. Groups stand in the order that `ColumnGroupBehavior.compare` tells
 * of, the rows with no value last, under "(Blank)".
 *
 * A heading's key is made of the values of its group and of those around it, so a
 * group that is there again after a change is the same row: it stays collapsed,
 * and the cursor stays on it.
 *
 * Throws, naming the column, when a value cannot be the key of a group, and when
 * there is no order to take a least or greatest value by.
 */
export function layOutByGroups(
  nodes: FetchAnswer["nodes"],
  groupBy: readonly GroupColumn[],
  columns: readonly GroupColumn[] = [],
): readonly RowNode[] {
  const laidOut: RowNode[] = [];
  function layOut(rows: readonly RowNode[], keysAround: readonly unknown[]): void {
    const depth = keysAround.length;
    if (depth === groupBy.length) {
      for (const node of rows) laidOut.push(nodeAtDepth(node, depth));
      return;
    }
    const column = groupBy[depth];
    for (const [key, rowsInGroup] of groupsBy(rows, column)) {
      const keys = [...keysAround, key];
      laidOut.push({
        rowKey: groupRowKey(keys),
        levelName: rowsInGroup[0].levelName,
        depth,
        kind: "group-header",
        values: totalsOf(rowsInGroup, columns),
        group: { colId: column.id, key, label: groupLabel(column, key), count: rowsInGroup.length },
      });
      layOut(rowsInGroup, keys);
    }
  }
  layOut(listOf(nodes), []);
  return laidOut;
}

/** The rows of each group of `column`, by its key, in the order the groups stand. */
function groupsBy(
  rows: readonly RowNode[],
  { id, compare, group }: GroupColumn,
): readonly (readonly [key: unknown, rows: readonly RowNode[]])[] {
  const rowsByKey = new Map<unknown, RowNode[]>();
  for (const node of rows) {
    const key = groupKeyOf(id, group, node.values[id]);
    const rowsInGroup = rowsByKey.get(key);
    if (rowsInGroup) rowsInGroup.push(node);
    else rowsByKey.set(key, [node]);
  }
  const compareKeys = group?.compare ?? (group?.getKey ? undefined : compare);
  return [...rowsByKey].sort(([a], [b]) => {
    if (a === null || b === null) return Number(a === null) - Number(b === null);
    return compareKeys?.(a, b) ?? 0;
  });
}

/**
 * The key that `value` groups under, null when it is blank. Rows share a group
 * when their keys are equal by SameValueZero, which agrees with naming the same
 * group (`groupRowKey`) only for primitive keys, so any other key throws.
 */
function groupKeyOf(colId: ColId, group: ColumnGroupBehavior | undefined, value: unknown): unknown {
  const key = group?.getKey ? group.getKey(value) : value;
  if (isEmptyCellValue(key)) return null;
  if (["string", "number", "boolean", "bigint"].includes(typeof key)) return key;
  const what = typeof key === "object" ? `a ${key?.constructor?.name ?? "bare object"}` : `a ${typeof key}`;
  throw new Error(
    `Column "${colId}": a group key must be a string, number, boolean or bigint, not ${what}; give the column a \`group.getKey\` that returns one.`,
  );
}

/**
 * The row key of the group that `keys` name, from the outermost group in. Each
 * key is written with its type, so the string `"1"` and the number `1` differ.
 */
function groupRowKey(keys: readonly unknown[]): RowKey {
  return JSON.stringify(keys.map((key) => (key === null || typeof key === "string" ? key : [typeof key, String(key)])));
}

function groupLabel({ group }: GroupColumn, key: unknown): string {
  if (key === null) return "(Blank)";
  return group?.formatLabel ? group.formatLabel(key) : String(key);
}

function totalsOf(rows: readonly RowNode[], columns: readonly GroupColumn[]): RowNode["values"] {
  const totals: Record<ColId, unknown> = {};
  for (const column of columns) {
    if (column.aggregate === undefined) continue;
    totals[column.id] = totalOf(
      rows.map(({ values }) => values[column.id]),
      column.aggregate,
      column,
    );
  }
  return totals;
}

function totalOf(values: readonly unknown[], aggregate: ColumnAggregate, { id, compare }: GroupColumn): unknown {
  if (typeof aggregate === "function") return aggregate(values);
  const present = values.filter((value) => !isEmptyCellValue(value));
  switch (aggregate) {
    case "count":
      return present.length;
    case "sum":
    case "average": {
      const numbers = present.map(Number).filter(Number.isFinite);
      if (numbers.length === 0) return null;
      const sum = numbers.reduce((total, number) => total + number, 0);
      return aggregate === "sum" ? sum : sum / numbers.length;
    }
    case "min":
    case "max": {
      if (!compare) throw new Error(`Column "${id}": "${aggregate}" needs the column to have a \`compare\`.`);
      const sign = aggregate === "min" ? 1 : -1;
      return present.length === 0
        ? null
        : present.reduce((kept, value) => (sign * compare(value, kept) < 0 ? value : kept));
    }
  }
}

function listOf(nodes: FetchAnswer["nodes"]): readonly RowNode[] {
  if (!NodeTable.is(nodes) && !NodeArrangement.is(nodes)) return nodes;
  const list: RowNode[] = [];
  NodeTable.scan(nodes, (batch) => void list.push(...batch));
  return list;
}

/** For each node laid out below the top, the one made of it last. */
const laidOutByNode = new WeakMap<RowNode, RowNode>();

/** `node` with `depth`: the same object each time while neither changes. */
function nodeAtDepth(node: RowNode, depth: number): RowNode {
  if (depthOf(node) === depth) return node;
  const known = laidOutByNode.get(node);
  if (known?.depth === depth) return known;
  const made = { ...node, depth };
  laidOutByNode.set(node, made);
  return made;
}
