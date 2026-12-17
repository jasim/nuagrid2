// The rows of one level, in order, as one immutable value. A change makes
// another table, which shares with the one before whatever did not change.
//
// Laws, which `node-table.fc.test.ts` checks against a plain array:
// - A table answers every question the same way for ever. What is done with
//   another, kept or thrown away, may change only what it costs in time and memory.
// - A row that did not change is the same `TreeNode` object from one table to
//   the next. What draws rows relies on it.
// - `nodeTableChange` may say that more changed than did, and never less.
//
// A position holds for one table. To name a row for longer, keep its `rowKey`.

import { describeValue, formatRowKey, problemWithNode, type NodeUpdate, type RowKey, type TreeNode } from "../shared";
import { NodeStorage, type StorageUpdate } from "./node-storage";

declare const nodeTableBrand: unique symbol;

/** Only the functions here make one or read what is in it. */
export type NodeTable = { readonly [nodeTableBrand]: true };

export type NodeTableResult =
  | { readonly ok: true; readonly table: NodeTable }
  /** `problem` says which row is wrong, and how. */
  | { readonly ok: false; readonly problem: string };

export type CreateNodeTableOptions = {
  /** The rows there were before. What did not change is shared with it, so that finding what did costs little. */
  readonly previous?: NodeTable;
  /** What to call the list in a `problem`. */
  readonly label?: string;
};

/** Given rows that stand together, of which the first is at `firstPosition`. `nodes` is good only until it returns. */
export type NodesVisitor = (nodes: readonly TreeNode[], firstPosition: number) => void;

export type NodeTableChange =
  /** The same rows in the same places, some with other values. "all" when they are too many to name. */
  | { readonly kind: "values"; readonly positions: readonly number[] | "all" }
  /** Rows came, went or moved, or became another kind. */
  | { readonly kind: "order" };

/** Past this many, a change does not name its rows: whoever holds rows asks about those. */
const MAX_NAMED_POSITIONS = 64;

const storageOf = (table: NodeTable) => table as unknown as NodeStorage;
const tableOf = (storage: NodeStorage) => storage as unknown as NodeTable;

export const NO_NODES: NodeTable = tableOf(NodeStorage.of([], new Map()));

export function isNodeTable(value: unknown): value is NodeTable {
  return value instanceof NodeStorage;
}

// -- Making a table --

/**
 * The table of `nodes`, or why the grid cannot show them. It is `previous`
 * itself when they are the same rows. `nodes` is read once, and may come from
 * outside the type system, as a server's JSON does.
 */
export function createNodeTable(nodes: unknown, options: CreateNodeTableOptions = {}): NodeTableResult {
  const { previous, label = "rows" } = options;
  if (!Array.isArray(nodes)) return { ok: false, problem: `${label}: expected a list of rows, got ${describeValue(nodes)}` };

  const inPlace = previous && storageWithValuesOf(storageOf(previous), nodes);
  if (inPlace) return { ok: true, table: tableOf(inPlace) };

  // Keys are unique in a level whatever the row's kind, which ids do not show: see docs/row-ontology.md.
  // Finding that out makes the index of keys, which the first row to be read needs anyway.
  const positionByKey = new Map<RowKey, number>();
  // By index, because a list's own iteration is host code and `forEach` skips holes.
  for (let position = 0; position < nodes.length; position++) {
    const node: unknown = nodes[position];
    const problem = problemWithNode(node);
    if (problem !== null) return { ok: false, problem: `${label}[${position}]${problem}` };
    const { rowKey } = node as TreeNode;
    const taken = positionByKey.get(rowKey);
    if (taken !== undefined) {
      return { ok: false, problem: `${label}[${position}]${formatRowKey(rowKey)}: ${label}[${taken}] already has this rowKey` };
    }
    positionByKey.set(rowKey, position);
  }
  return { ok: true, table: tableOf(NodeStorage.of(nodes as readonly TreeNode[], positionByKey)) };
}

/** `storage` with the values of `nodes`, or null unless each is a row that stands where one of its key and kind stood. */
function storageWithValuesOf(storage: NodeStorage, nodes: readonly unknown[]): NodeStorage | null {
  if (nodes.length !== storage.count) return null;
  const replaced = new Map<number, TreeNode>();
  for (let position = 0; position < nodes.length; position++) {
    const before = storage.nodeAt(position)!;
    const node = nodes[position];
    if (node === before) continue;
    if (problemWithNode(node) !== null || !hasSamePlace(before, node as TreeNode)) return null;
    replaced.set(position, node as TreeNode);
  }
  return replaced.size === 0 ? storage : storage.withNodesAt(replaced);
}

/**
 * The table after `updates`, made in turn, or why one of them cannot be made, and
 * then none is. However many there are, they make one new table.
 */
export function updateNodes(table: NodeTable, updates: readonly NodeUpdate[]): NodeTableResult {
  const storage = storageOf(table);
  const replaced = new Map<number, TreeNode>();
  const removed = new Set<number>();
  const insertedBefore = new Map<number, TreeNode[]>();
  /** The position that each inserted row stands before. */
  const anchorOfInserted = new Map<RowKey, number>();

  const positionIn = (rowKey: RowKey) => {
    const position = storage.positionOf(rowKey);
    return removed.has(position) ? -1 : position;
  };
  const refused = (index: number, why: string): NodeTableResult => ({ ok: false, problem: `updates[${index}]${why}` });

  for (let index = 0; index < updates.length; index++) {
    const update = updates[index];
    const rowKey = update.do === "remove" ? update.rowKey : update.node?.rowKey;
    if (update.do !== "remove") {
      const problem = problemWithNode(update.node);
      if (problem !== null) return refused(index, problem);
    }
    const anchor = anchorOfInserted.get(rowKey);
    const position = anchor === undefined ? positionIn(rowKey) : -1;
    const isThere = anchor !== undefined || position >= 0;

    if (update.do === "insert") {
      if (isThere) return refused(index, `${formatRowKey(rowKey)}: a row already has this rowKey`);
      const { beforeRowKey } = update;
      const anchorOfNext = beforeRowKey === undefined ? storage.count : (anchorOfInserted.get(beforeRowKey) ?? positionIn(beforeRowKey));
      if (anchorOfNext < 0) return refused(index, `${formatRowKey(rowKey)}: no row has the rowKey ${JSON.stringify(beforeRowKey)} to go before`);
      const inserted = insertedBefore.get(anchorOfNext) ?? [];
      insertedBefore.set(anchorOfNext, inserted);
      const next = beforeRowKey !== undefined && anchorOfInserted.has(beforeRowKey) ? indexOfKey(inserted, beforeRowKey) : inserted.length;
      inserted.splice(next, 0, update.node);
      anchorOfInserted.set(rowKey, anchorOfNext);
      continue;
    }

    if (!isThere) return refused(index, `${formatRowKey(rowKey)}: no row has this rowKey`);
    if (anchor !== undefined) {
      const inserted = insertedBefore.get(anchor)!;
      const at = indexOfKey(inserted, rowKey);
      if (update.do === "replace") {
        inserted[at] = update.node;
      } else {
        inserted.splice(at, 1);
        if (inserted.length === 0) insertedBefore.delete(anchor);
        anchorOfInserted.delete(rowKey);
      }
    } else if (update.do === "replace") {
      if (update.node === storage.nodeAt(position)) replaced.delete(position);
      else replaced.set(position, update.node);
    } else {
      replaced.delete(position);
      removed.add(position);
    }
  }

  if (removed.size === 0 && insertedBefore.size === 0) {
    return { ok: true, table: replaced.size === 0 ? table : tableOf(storage.withNodesAt(replaced)) };
  }
  const update: StorageUpdate = { replaced, removed, insertedBefore };
  return { ok: true, table: tableOf(storage.withUpdate(update)) };
}

function indexOfKey(nodes: readonly TreeNode[], rowKey: RowKey): number {
  return nodes.findIndex((node) => node.rowKey === rowKey);
}

/**
 * The rows at the positions `order` lists, in that order: a sort, a filter, or
 * both. The rows stay where they are, and only the numbers are kept.
 *
 * Throws when `order` lists a row twice, or one that is not there.
 *
 * `order` belongs to the table from then on and must not change. While the
 * order is the same, pass the same object, so that a change of values is
 * known to be no more than that.
 */
export function arrangeNodes(table: NodeTable, order: Uint32Array): NodeTable {
  return tableOf(storageOf(table).arranged(order));
}

// -- Reading a table --

export function nodeCount(table: NodeTable): number {
  return storageOf(table).count;
}

/** The row at `position`, or undefined when none is there. */
export function nodeAt(table: NodeTable, position: number): TreeNode | undefined {
  return storageOf(table).nodeAt(position);
}

/** Where the row with `rowKey` is, or -1 when it is not there. */
export function positionOf(table: NodeTable, rowKey: RowKey): number {
  return storageOf(table).positionOf(rowKey);
}

/**
 * Gives `visit` the rows from `from` up to `to`, some at a time. This is the
 * way to read every row, for a sort, a search or a total, and costs as much as
 * there are. To leave room for other work, read a part at a time.
 */
export function scanNodes(table: NodeTable, visit: NodesVisitor, from = 0, to = nodeCount(table)): void {
  storageOf(table).scan(visit, Math.max(0, from), Math.min(to, nodeCount(table)));
}

// -- Comparing tables --

/** How `after` differs from `before`, or null when they hold the same rows. Cheap when one was made from the other. */
export function nodeTableChange(before: NodeTable, after: NodeTable): NodeTableChange | null {
  if (before === after) return null;
  const from = storageOf(before);
  const to = storageOf(after);
  if (from.count !== to.count) return { kind: "order" };

  const positions: number[] = [];
  let changed = 0;
  const isInPlace = to.eachDifference(from, (position, was, is) => {
    if (!hasSamePlace(was, is)) return false;
    if (changed++ < MAX_NAMED_POSITIONS) positions.push(position);
    return true;
  });
  if (!isInPlace) return { kind: "order" };
  if (changed === 0) return null;
  return { kind: "values", positions: changed > MAX_NAMED_POSITIONS ? "all" : positions.sort((a, b) => a - b) };
}

/** Whether only the values of `node` may differ from those of `before`, so that a list of rows shows the same of both. */
function hasSamePlace(before: TreeNode, node: TreeNode): boolean {
  return (
    before.rowKey === node.rowKey &&
    (before.kind ?? "record") === (node.kind ?? "record") &&
    before.variant === node.variant
  );
}
