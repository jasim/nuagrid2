// Authoritative row store for a single grid level, backed by the `NodeTable`
// or `NodeArrangement` from its data source.
//
// `ListedRows` holds every row loaded for the level as the nodes it came as,
// while the UI only mounts and subscribes to the rows currently in view
// (reading them from here on demand):
// - A row is the node it came as. `nodeById` reads that node, which stays the
//   same object while the row is unchanged; `byId` and `between` make a
//   `LevelRow` of it afresh on each read.
// - `RowSequence` tracks only list structure (order, count, kind, variant) and
//   keeps its reference across value-only updates so list/virtualizer views do
//   not re-render when only cell values change.
//
// Sections: Types, Constructors, Reads, Updates, Internal.

import { NodeArrangement, NodeTable } from "../node-table";
import {
  canHoldCursor,
  createLevelRow,
  LevelPath,
  namespaceFor,
  RowId,
  rowKindOf,
  SomeRows,
  type LevelRow,
  type RowKind,
  type RowsChange,
  type RowNode,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** The rows of a level, with their values. By convention, only the functions here read its fields or make a new one. */
export type ListedRows = {
  readonly listing: RowListing;
  readonly sequence: RowSequence;
};

/**
 * The `RowRef` of each row, in order, without their values: the same object
 * until a row comes, goes or moves, or becomes another kind or variant. By convention, only the functions here read its fields.
 */
export type RowSequence = {
  /** As they were when the sequence last changed, so the values in them may be old. */
  readonly listing: RowListing;
};

export type RowRef = {
  readonly id: RowId;
  // What a renderer keys the row's element by. It is the id, except that a
  // saved draft, whose id changes, keeps the key and so the element it had.
  readonly renderKey: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

export type ReplaceNodesResult =
  /** `change` is null when they are the rows there were, and then `rows` is the same object. */
  | { readonly ok: true; readonly rows: ListedRows; readonly change: RowsChange | null }
  /** The grid cannot show what came. */
  | { readonly ok: false; readonly error: Error };

// ============================================================================
// Constructors
// ============================================================================

/** The listed rows of the level at `path`, before any have come. */
export function create(path: LevelPath): ListedRows {
  const listing: RowListing = { path, nodes: null };
  return { listing, sequence: { listing } };
}

// ============================================================================
// Reads
// ============================================================================

/** The `RowRef` of each row, in order, without their values. */
export function sequence(rows: ListedRows): RowSequence {
  return rows.sequence;
}

/** Whether an answer has ever brought the level's rows, which may be none. */
export function isLoaded(rows: ListedRows): boolean {
  return rows.listing.nodes !== null;
}

/** How many rows are listed. */
export function count(rows: ListedRows | RowSequence): number {
  return NodeTable.nodeCount(nodesOf(rows.listing));
}

/** The node of the listed row with `rowId`, or undefined when it is not listed. The same object while the row is unchanged. */
export function nodeById(rows: ListedRows, rowId: RowId): RowNode | undefined {
  const { listing } = rows;
  const position = rowPosition(listing, rowId);
  return position >= 0 ? NodeTable.nodeAt(nodesOf(listing), position) : undefined;
}

/** Zero-based index of `rowId` in `rows`, or -1 if it is not listed. */
export function positionOf(rows: ListedRows, rowId: RowId): number {
  return rowPosition(rows.listing, rowId);
}

/** The listed row with `rowId`, or undefined when it is not listed. */
export function byId(rows: ListedRows, rowId: RowId): LevelRow | undefined {
  const node = nodeById(rows, rowId);
  return node && createLevelRow(rowId, node);
}

/** The rows from position `from` up to `to`, with their values. */
export function between(rows: ListedRows, from: number, to: number): readonly LevelRow[] {
  return readRange(rows.listing, from, to, createLevelRow);
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function refsBetween(rowSequence: RowSequence, from: number, to: number): readonly RowRef[] {
  return readRange(rowSequence.listing, from, to, (id, node) => ({ id, renderKey: id, kind: rowKindOf(node), variant: node.variant }));
}

/**
 * Returns the ID of the nearest row that can hold a cell cursor (`"cell"`) or
 * whole-row cursor (`"row"`), starting at `position` and scanning `"down"` or
 * `"up"`. Returns `undefined` if no matching row exists in that direction.
 * Only inspects the rows it scans past.
 */
export function nearestCursorRowId(rows: ListedRows, position: number, direction: "down" | "up", at: "row" | "cell"): RowId | undefined {
  const { path } = rows.listing;
  const nodes = nodesOf(rows.listing);
  const towards = direction === "down" ? 1 : -1;
  for (let next = position; ; next += towards) {
    const node = NodeTable.nodeAt(nodes, next);
    if (node === undefined) return undefined;
    if (canHoldCursor(rowKindOf(node), at)) return rowIdOf(path, node);
  }
}

/** The ids of `candidates` that are listed, or with "all" of every row, in the order they are. */
export function idsAmong(rows: ListedRows, candidates: SomeRows<RowId>): readonly RowId[] {
  if (candidates === "all") return readRange(rows.listing, 0, count(rows), (id) => id);
  return candidates
    .map((rowId) => ({ rowId, position: rowPosition(rows.listing, rowId) }))
    .filter(({ position }) => position >= 0)
    .sort((a, b) => a.position - b.position)
    .map(({ rowId }) => rowId);
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Replaces the level's stored nodes with `incomingNodes` (a raw `RowNode[]`,
 * `NodeTable`, or `NodeArrangement` from the data source) and returns the
 * minimal `RowsChange` invalidation signal for downstream subscribers.
 *
 * Diffing is by `RowNode` reference identity (`===`), not deep value equality:
 * - No changes: returns the same `ListedRows` with `change: null`. A first
 *   answer with no rows is a change, `values` that names none, since the level
 *   is loaded from then on.
 * - Same rows in the same positions with new `RowNode` references (e.g. an
 *   in-memory edit or a fresh REST response): preserves `rows.sequence` and
 *   returns `{ kind: "values", rowIds }` as an invalidation signal. When many
 *   rows change, `rowIds` collapses to `"all"` rather than listing every ID—the
 *   outer store only notifies currently mounted row subscribers to re-read
 *   their values, while unmounted rows stay untouched until read.
 * - Rows added, removed, reordered, or changed in `kind`/`variant`: builds a
 *   new `RowSequence` and returns `{ kind: "sequence" }`.
 */
export function replaceNodes(rows: ListedRows, incomingNodes: unknown): ReplaceNodesResult {
  const { path } = rows.listing;
  const previous = nodesOf(rows.listing);
  let nodes: NodeTable | NodeArrangement;
  if (NodeTable.isNodeTable(incomingNodes) || NodeArrangement.isNodeArrangement(incomingNodes)) nodes = incomingNodes;
  else {
    const made = NodeTable.create(incomingNodes, { previous: NodeTable.isNodeTable(previous) ? previous : undefined, label: formatPath(path) });
    if (!made.ok) return { ok: false, error: new Error(made.problem) };
    nodes = made.table;
  }

  const change = NodeTable.nodeTableChange(previous, nodes);
  if (change === null && isLoaded(rows)) return { ok: true, rows, change };
  const listing: RowListing = { path, nodes };
  if (change === null) return { ok: true, rows: { listing, sequence: rows.sequence }, change: { kind: "values", rowIds: [] } };
  if (change.kind === "sequence") {
    return { ok: true, rows: { listing, sequence: { listing } }, change };
  }
  const { positions } = change;
  const rowIds = SomeRows.map(positions, (position) => rowIdOf(path, NodeTable.nodeAt(nodes, position)!));
  return { ok: true, rows: { listing, sequence: rows.sequence }, change: { kind: "values", rowIds } };
}

// ============================================================================
// Internal
// ============================================================================

type RowListing = {
  readonly path: LevelPath;
  /** Null until an answer has brought the level's rows. */
  readonly nodes: NodeTable | NodeArrangement | null;
};

/** The nodes of a listing, none before any have come. */
function nodesOf({ nodes }: RowListing): NodeTable | NodeArrangement {
  return nodes ?? NodeTable.NO_NODES;
}

/** Where a row is listed, or -1 when it is not. */
function rowPosition(listing: RowListing, rowId: RowId): number {
  const { path } = listing;
  const nodes = nodesOf(listing);
  const position = NodeTable.positionOf(nodes, RowId.rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return position >= 0 && rowIdOf(path, NodeTable.nodeAt(nodes, position)!) === rowId ? position : -1;
}

function readRange<T>(
  listing: RowListing,
  from: number,
  to: number,
  read: (rowId: RowId, node: RowNode) => T,
): readonly T[] {
  const { path } = listing;
  const nodes = nodesOf(listing);
  const found: T[] = [];
  const end = Math.min(to, NodeTable.nodeCount(nodes));
  for (let position = Math.max(0, from); position < end; position++) {
    const node = NodeTable.nodeAt(nodes, position)!;
    found.push(read(rowIdOf(path, node), node));
  }
  return found;
}

function rowIdOf(path: LevelPath, node: RowNode): RowId {
  return RowId.create(path, namespaceFor(rowKindOf(node)), node.rowKey);
}

/** Formats a level path for error messages: `orders (rowKey "1") > lines`. */
function formatPath(path: LevelPath): string {
  const above = LevelPath.parent(path);
  if (above === null) return LevelPath.levelName(path);
  return `${formatPath(above.parent)} (rowKey ${JSON.stringify(above.parentRowKey)}) > ${above.childLevelName}`;
}
