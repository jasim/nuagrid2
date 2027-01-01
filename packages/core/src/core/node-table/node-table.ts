// Immutable, ordered collection of `RowNode`s for a single grid level.
//
// Every update returns a new `NodeTable` without mutating previous versions.
// Internally (`NodeStorage`), references to `RowNode` objects are stored in
// 1,024-slot chunks separately from row order (`slotOrder`), so copy-on-write
// edits clone only touched chunks, `change` skips untouched chunks by reference
// equality, and unchanged rows keep their `RowNode` object identity across
// versions.
//
// Read functions (`count`, `at`, `positionOf`, `byKey`, `scan`, `change`, and
// `insertNodeBefore`) accept either a `NodeTable` or a `NodeArrangement` (for an
// arrangement, they reflect only included rows in arranged order). Positions
// are valid only within a single snapshot, so identify a row across versions
// by its `rowKey`.
//
// Example lifecycle:
//
//   const created = NodeTable.create(nodes);
//   if (!created.ok) throw new Error(created.problem);
//   const updated = NodeTable.update(created.table, [{ kind: "replace", node: edited }]);
//   if (updated.ok) {
//     const diff = NodeTable.change(created.table, updated.table);
//   }

import {
  describeValue,
  formatRowKey,
  findProblemInNode,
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

/** Opaque immutable table of `RowNode`s. Construct and read it only through `NodeTable` functions. */
export type NodeTable = { readonly [nodeTableBrand]: true };

/** Result of `create` or `update`, returning either the built `table` or a human-readable `problem`. */
export type NodeTableResult =
  | { readonly ok: true; readonly table: NodeTable }
  /** Describes which input row or update failed validation and why. */
  | { readonly ok: false; readonly problem: string };

/** Optional settings for `NodeTable.create`. */
export type NodeTableOptions = {
  /** Previous table for the same level. When the new array has the same rows in the same places, storage is shared with `previous` so diffs stay cheap. */
  readonly previous?: NodeTable;
  /** Label prefixed to validation error messages (defaults to `"rows"`). */
  readonly label?: string;
};

/** Callback passed to `scan`, receiving a contiguous slice of `RowNode`s starting at `firstPosition`. Do not retain `nodes` after the callback returns, because the buffer may be reused for the next batch. */
export type NodesVisitor = (nodes: readonly RowNode[], firstPosition: number) => void;

/** Diff returned by `NodeTable.change`. May over-report changes, but never under-reports them. */
export type NodeTableChange =
  /** Same rows in the same positions, with updated `RowNode` references at `positions` (up to 64 sorted indices, or `"all"` when more changed). */
  | { readonly kind: "values"; readonly positions: SomeRows<number> }
  /** Rows were added, removed, or moved, or at least one row changed `kind`, `variant`, `depth`, `hasDetails`, or `isContextOnly`. */
  | { readonly kind: "sequence" };

// ============================================================================
// Constructors
// ============================================================================

/** Shared empty `NodeTable`. */
export const NO_NODES: NodeTable = asNodeTable(NodeStorage.create([], new Map()));

/**
 * Validates `nodes` (which may be untrusted external data) and builds a
 * `NodeTable`, or returns `{ ok: false, problem }` if `nodes` is not an array,
 * any element fails `findProblemInNode`, or two rows share a `rowKey` (keys must
 * be unique within a level across all row kinds).
 *
 * When `options.previous` is supplied and every element is the same row by
 * `hasSameRowReference` at the same index, shares storage with `previous`
 * (returning `previous` itself if every element is `===`).
 */
export function create(nodes: unknown, options: NodeTableOptions = {}): NodeTableResult {
  const { previous, label = "rows" } = options;
  if (!Array.isArray(nodes))
    return { ok: false, problem: `${label}: expected a list of rows, got ${describeValue(nodes)}` };

  const inPlace = previous && replaceNodesIfSameRows(storageOf(previous), nodes);
  if (inPlace) return { ok: true, table: asNodeTable(inPlace) };

  // Keys must be unique across all row kinds in a level, and building this map also supplies the initial key index.
  const positionByKey = new Map<RowKey, number>();
  // Iterate by numeric index instead of `for..of` or `forEach` so sparse array holes are validated and host iterators are not invoked.
  for (let position = 0; position < nodes.length; position++) {
    const node: unknown = nodes[position];
    const problem = findProblemInNode(node);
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

/** Returns `true` when `value` is a `NodeTable` (`false` for a `NodeArrangement`). */
export function is(value: unknown): value is NodeTable {
  return value instanceof NodeStorage;
}

/** Returns the number of rows in `nodes` (for a `NodeArrangement`, only included rows). */
export function count(nodes: NodeTable | NodeArrangement): number {
  return storageOf(nodes).count;
}

/** Returns the `RowNode` at 0-based `position`, or `undefined` if out of bounds. */
export function at(nodes: NodeTable | NodeArrangement, position: number): RowNode | undefined {
  return storageOf(nodes).nodeAt(position);
}

/** Returns the 0-based position of `rowKey` in `nodes`, or `-1` if absent (including rows excluded by a `NodeArrangement`). */
export function positionOf(nodes: NodeTable | NodeArrangement, rowKey: RowKey): number {
  return storageOf(nodes).positionOf(rowKey);
}

/** Returns the `RowNode` with `rowKey`, or `undefined` if absent (or excluded by a `NodeArrangement`). */
export function byKey(nodes: NodeTable | NodeArrangement, rowKey: RowKey): RowNode | undefined {
  return at(nodes, positionOf(nodes, rowKey));
}

/**
 * Visits rows in `[Math.max(0, from), Math.min(to, count(nodes)))` in batches
 * by calling `visit(batch, firstPosition)`. Use this for full-level operations
 * such as sorting, searching, or aggregating, with cost proportional to the
 * range length.
 */
export function scan(nodes: NodeTable | NodeArrangement, visit: NodesVisitor, from = 0, to = count(nodes)): void {
  storageOf(nodes).scan(visit, Math.max(0, from), Math.min(to, count(nodes)));
}

/**
 * Compares `before` and `after`, returning `null` if every row has the same
 * object identity in the same position, `{ kind: "values", positions }` if
 * only values changed, or `{ kind: "sequence" }` if row count, order, keys,
 * kinds, variants, depths, `hasDetails` or `isContextOnly` changed. Cheap when `before` and `after`
 * share storage lineage because untouched chunks are skipped by reference equality.
 */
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
 * Applies `updates` sequentially and atomically to `table`, producing one new
 * `NodeTable` (or returning `table` itself if nothing changed). Returns
 * `{ ok: false, problem }` without modifying anything if any node fails
 * validation, an `"insert"` duplicates an existing `rowKey` or targets a
 * missing `beforeRowKey`, or a `"replace"`/`"remove"` targets a missing `rowKey`.
 */
export function update(table: NodeTable, updates: readonly NodeUpdate[]): NodeTableResult {
  const storage = storageOf(table);
  const replaced = new Map<number, RowNode>();
  const removed = new Set<number>();
  const insertedBefore = new Map<number, RowNode[]>();
  // Maps each newly inserted row key to the original table position it will be placed before.
  const anchorOfInserted = new Map<RowKey, number>();

  /** Returns the position of `rowKey` in `table`, or `-1` if missing or already removed in this batch. */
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
      const problem = findProblemInNode(update.node);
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
    return { ok: true, table: replaced.size === 0 ? table : asNodeTable(storage.replaceNodesAt(replaced)) };
  }
  const storageUpdate: StorageUpdate = { replaced, removed, insertedBefore };
  return { ok: true, table: asNodeTable(storage.update(storageUpdate)) };
}

/**
 * Inserts `node` (whose `rowKey` must not already be present in `nodes`)
 * immediately before `position`, returning a `NodeTable`. When `nodes` is a
 * `NodeArrangement`, materializes its included rows in their current order as
 * a `NodeTable`, because the arrangement's filter rule might otherwise exclude
 * `node`.
 */
export function insertNodeBefore(nodes: NodeTable | NodeArrangement, position: number, node: RowNode): NodeTable {
  const insertedBefore = new Map([[position, [node]]]);
  return asNodeTable(storageOf(nodes).update({ replaced: new Map(), removed: new Set(), insertedBefore }));
}

// ============================================================================
// Internal
// ============================================================================

/** Above this many changed rows, `change` reports `"all"` rather than listing every position. */
const MAX_NAMED_POSITIONS = 64;

/** Fast path for `create`: replaces the nodes of `storage` when `nodes` are the same rows (by `hasSameRowReference`) at the same positions, or returns `null` to fall back to a full rebuild. */
function replaceNodesIfSameRows(storage: NodeStorage, nodes: readonly unknown[]): NodeStorage | null {
  if (nodes.length !== storage.count) return null;
  const replaced = new Map<number, RowNode>();
  for (let position = 0; position < nodes.length; position++) {
    const before = storage.nodeAt(position)!;
    const node = nodes[position];
    if (node === before) continue;
    if (findProblemInNode(node) !== null || !hasSameRowReference(before, node as RowNode)) return null;
    replaced.set(position, node as RowNode);
  }
  return replaced.size === 0 ? storage : storage.replaceNodesAt(replaced);
}

function indexOfKey(nodes: readonly RowNode[], rowKey: RowKey): number {
  return nodes.findIndex((node) => node.rowKey === rowKey);
}
