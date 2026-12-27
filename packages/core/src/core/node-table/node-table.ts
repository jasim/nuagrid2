// Immutable, ordered collection of rows for a single grid level.
//
// Every update returns a new `NodeTable` without mutating previous versions.
// Under the hood (`NodeStorage`), row references are stored in 1,024-slot chunks
// separate from their row order (`slotOrder`). The actual row data lives in
// the `RowNode` objects—chunks hold only references to them—so copy-on-write
// edits only clone touched chunks, diffs skip untouched chunks by reference
// equality, and unchanged rows preserve object identity across versions.
//
// Invariants (verified against a plain array in `node-table.fc.test.ts`):
// - Pure immutability: a table's answers never change, regardless of later
//   updates or sibling versions (shared internals affect only time/memory cost).
// - Reference stability: an unchanged row is the exact same `RowNode` instance
//   across versions (renderers rely on `===` to skip work).
// - Sound diffs: `change` may over-report changes, never under-report.
//
// Positions are valid only for a single `NodeTable` snapshot; identify a row
// across versions by its `rowKey`.

import {
  describeValue,
  formatRowKey,
  problemWithNode,
  type NodeUpdate,
  type RowKey,
  type RowNode,
  type SomeRows,
} from "../shared";
import type { NodeArrangement } from "./node-arrangement";
import { hasSameRowReference } from "./same-row-reference";
import { NodeStorage, storageOf, asNodeTable, type StorageUpdate } from "./node-storage";

// ============================================================================
// Types
// ============================================================================

declare const nodeTableBrand: unique symbol;

/** Only the functions here make one or read what is in it. */
export type NodeTable = { readonly [nodeTableBrand]: true };

export type NodeTableResult =
  | { readonly ok: true; readonly table: NodeTable }
  /** `problem` says which row is wrong, and how. */
  | { readonly ok: false; readonly problem: string };

export type NodeTableOptions = {
  /** The rows there were before. What did not change is shared with it, so that finding what did costs little. */
  readonly previous?: NodeTable;
  /** What to call the list in a `problem`. */
  readonly label?: string;
};

/** Given rows that stand together, of which the first is at `firstPosition`. `nodes` is good only until it returns. */
export type NodesVisitor = (nodes: readonly RowNode[], firstPosition: number) => void;

export type NodeTableChange =
  /** The same rows in the same places, some with other values. "all" when they are too many to name. */
  | { readonly kind: "values"; readonly positions: SomeRows<number> }
  /** Rows came, went or moved, or one became another kind or variant or stands at another depth: the `RowSequence` changed. */
  | { readonly kind: "sequence" };

// ============================================================================
// Constructors
// ============================================================================

export const NO_NODES: NodeTable = asNodeTable(NodeStorage.create([], new Map()));

/**
 * The table of `nodes`, or why the grid cannot list them. It is `previous`
 * itself when they are the same rows. `nodes` is read once, and may come from
 * outside the type system, as a server's JSON does.
 */
export function create(nodes: unknown, options: NodeTableOptions = {}): NodeTableResult {
  const { previous, label = "rows" } = options;
  if (!Array.isArray(nodes))
    return { ok: false, problem: `${label}: expected a list of rows, got ${describeValue(nodes)}` };

  const inPlace = previous && storageWithValuesOf(storageOf(previous), nodes);
  if (inPlace) return { ok: true, table: asNodeTable(inPlace) };

  // Keys are unique in a level whatever the row's kind, which ids do not show: see docs/row-ontology.md.
  // Finding that out makes the index of keys, which the first row to be read needs anyway.
  const positionByKey = new Map<RowKey, number>();
  // By index, because a list's own iteration is host code and `forEach` skips holes.
  for (let position = 0; position < nodes.length; position++) {
    const node: unknown = nodes[position];
    const problem = problemWithNode(node);
    if (problem !== null) return { ok: false, problem: `${label}[${position}]${problem}` };
    const { rowKey } = node as RowNode;
    const existingPosition = positionByKey.get(rowKey);
    if (existingPosition !== undefined) {
      return {
        ok: false,
        problem: `${label}[${position}]${formatRowKey(rowKey)}: ${label}[${existingPosition}] already has this rowKey`,
      };
    }
    positionByKey.set(rowKey, position);
  }
  return { ok: true, table: asNodeTable(NodeStorage.create(nodes as readonly RowNode[], positionByKey)) };
}

// ============================================================================
// Reads
// ============================================================================

/** Whether `value` is a node table. An arrangement of one is not. */
export function is(value: unknown): value is NodeTable {
  return value instanceof NodeStorage;
}

/** How many rows there are. */
export function count(nodes: NodeTable | NodeArrangement): number {
  return storageOf(nodes).count;
}

/** The row at `position`, or undefined when none is there. */
export function at(nodes: NodeTable | NodeArrangement, position: number): RowNode | undefined {
  return storageOf(nodes).nodeAt(position);
}

/** Where the row with `rowKey` is, or -1 when it is not there. */
export function positionOf(nodes: NodeTable | NodeArrangement, rowKey: RowKey): number {
  return storageOf(nodes).positionOf(rowKey);
}

/** The row with `rowKey`, or undefined when it is not there. An arrangement does not give a row that it leaves out. */
export function byKey(nodes: NodeTable | NodeArrangement, rowKey: RowKey): RowNode | undefined {
  return at(nodes, positionOf(nodes, rowKey));
}

/**
 * Gives `visit` the rows from `from` up to `to`, a batch at a time. This is the
 * way to read every row, for a sort, a search or a total, and costs as much as
 * there are. To leave room for other work, read a part at a time.
 */
export function scan(nodes: NodeTable | NodeArrangement, visit: NodesVisitor, from = 0, to = count(nodes)): void {
  storageOf(nodes).scan(visit, Math.max(0, from), Math.min(to, count(nodes)));
}

/** How `after` differs from `before`, or null when they hold the same rows. Cheap when one was made from the other. */
export function change(
  before: NodeTable | NodeArrangement,
  after: NodeTable | NodeArrangement,
): NodeTableChange | null {
  if (before === after) return null;
  const storageBefore = storageOf(before);
  const storageAfter = storageOf(after);
  if (storageBefore.count !== storageAfter.count) return { kind: "sequence" };

  const firstMovedPosition = storageAfter.firstMovedPositionSince(storageBefore);
  if (
    firstMovedPosition !== -1 &&
    !hasSameRowReference(storageBefore.nodeAt(firstMovedPosition)!, storageAfter.nodeAt(firstMovedPosition)!)
  )
    return { kind: "sequence" };

  const positions: number[] = [];
  let changedCount = 0;
  const isInPlace = storageAfter.everyDifference(
    storageBefore,
    firstMovedPosition === -1,
    (position, nodeBefore, nodeAfter) => {
      if (!hasSameRowReference(nodeBefore, nodeAfter)) return false;
      if (changedCount++ < MAX_NAMED_POSITIONS) positions.push(position);
      return true;
    },
  );
  if (!isInPlace) return { kind: "sequence" };
  if (changedCount === 0) return null;
  return { kind: "values", positions: changedCount > MAX_NAMED_POSITIONS ? "all" : positions.sort((a, b) => a - b) };
}

// ============================================================================
// Updates
// ============================================================================

/**
 * The table after `updates`, made in turn, or why one of them cannot be made, and
 * then none is. However many there are, they make one new table.
 */
export function update(table: NodeTable, updates: readonly NodeUpdate[]): NodeTableResult {
  const storage = storageOf(table);
  const replaced = new Map<number, RowNode>();
  const removed = new Set<number>();
  const insertedBefore = new Map<number, RowNode[]>();
  /** The position that each inserted row stands before. */
  const anchorOfInserted = new Map<RowKey, number>();

  /** Where a row of `table` is, or -1 when it is not there or an update removed it. */
  const remainingPositionOf = (rowKey: RowKey) => {
    const position = storage.positionOf(rowKey);
    return removed.has(position) ? -1 : position;
  };
  const problemAt = (index: number, problem: string): NodeTableResult => ({
    ok: false,
    problem: `updates[${index}]${problem}`,
  });

  for (let index = 0; index < updates.length; index++) {
    const update = updates[index];
    const rowKey = update.kind === "remove" ? update.rowKey : update.node?.rowKey;
    if (update.kind !== "remove") {
      const problem = problemWithNode(update.node);
      if (problem !== null) return problemAt(index, problem);
    }
    const anchor = anchorOfInserted.get(rowKey);
    const position = anchor === undefined ? remainingPositionOf(rowKey) : -1;
    const isPresent = anchor !== undefined || position >= 0;

    if (update.kind === "insert") {
      if (isPresent) return problemAt(index, `${formatRowKey(rowKey)}: a row already has this rowKey`);
      const { beforeRowKey } = update;
      const anchorOfNext =
        beforeRowKey === undefined
          ? storage.count
          : (anchorOfInserted.get(beforeRowKey) ?? remainingPositionOf(beforeRowKey));
      if (anchorOfNext < 0)
        return problemAt(
          index,
          `${formatRowKey(rowKey)}: no row has the rowKey ${JSON.stringify(beforeRowKey)} to go before`,
        );
      const inserted = insertedBefore.get(anchorOfNext) ?? [];
      insertedBefore.set(anchorOfNext, inserted);
      const insertAt =
        beforeRowKey !== undefined && anchorOfInserted.has(beforeRowKey)
          ? indexOfKey(inserted, beforeRowKey)
          : inserted.length;
      inserted.splice(insertAt, 0, update.node);
      anchorOfInserted.set(rowKey, anchorOfNext);
      continue;
    }

    if (!isPresent) return problemAt(index, `${formatRowKey(rowKey)}: no row has this rowKey`);
    if (anchor !== undefined) {
      const inserted = insertedBefore.get(anchor)!;
      const insertedIndex = indexOfKey(inserted, rowKey);
      if (update.kind === "replace") {
        inserted[insertedIndex] = update.node;
      } else {
        inserted.splice(insertedIndex, 1);
        if (inserted.length === 0) insertedBefore.delete(anchor);
        anchorOfInserted.delete(rowKey);
      }
    } else if (update.kind === "replace") {
      if (update.node === storage.nodeAt(position)) replaced.delete(position);
      else replaced.set(position, update.node);
    } else {
      replaced.delete(position);
      removed.add(position);
    }
  }

  if (removed.size === 0 && insertedBefore.size === 0) {
    return { ok: true, table: replaced.size === 0 ? table : asNodeTable(storage.withNodesAt(replaced)) };
  }
  const storageUpdate: StorageUpdate = { replaced, removed, insertedBefore };
  return { ok: true, table: asNodeTable(storage.withUpdate(storageUpdate)) };
}

/**
 * `nodes` with `node`, a row they do not have, before the row at `position`. An
 * arrangement becomes a table of the rows it includes, in their order: its rule may
 * be what leaves the row out, and would do so again.
 */
export function withNodeBefore(nodes: NodeTable | NodeArrangement, position: number, node: RowNode): NodeTable {
  const insertedBefore = new Map([[position, [node]]]);
  return asNodeTable(storageOf(nodes).withUpdate({ replaced: new Map(), removed: new Set(), insertedBefore }));
}

// ============================================================================
// Internal
// ============================================================================

/** Past this many, a change does not name its rows: whoever holds rows asks about those. */
const MAX_NAMED_POSITIONS = 64;

/** `storage` with the values of `nodes`, or null unless each is a row that stands where one of its key and kind stood. */
function storageWithValuesOf(storage: NodeStorage, nodes: readonly unknown[]): NodeStorage | null {
  if (nodes.length !== storage.count) return null;
  const replaced = new Map<number, RowNode>();
  for (let position = 0; position < nodes.length; position++) {
    const before = storage.nodeAt(position)!;
    const node = nodes[position];
    if (node === before) continue;
    if (problemWithNode(node) !== null || !hasSameRowReference(before, node as RowNode)) return null;
    replaced.set(position, node as RowNode);
  }
  return replaced.size === 0 ? storage : storage.withNodesAt(replaced);
}

function indexOfKey(nodes: readonly RowNode[], rowKey: RowKey): number {
  return nodes.findIndex((node) => node.rowKey === rowKey);
}
