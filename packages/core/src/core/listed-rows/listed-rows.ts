// Authoritative row store for a single grid level, backed by the `NodeTable`
// or `NodeArrangement` from its data source.
//
// `ListedRows` holds every row loaded for the level, while the UI only mounts
// and subscribes to the rows currently in view (reading them from here on
// demand). `LevelRow` wrappers are built lazily on read and cached in a
// `WeakMap` keyed by `RowNode`:
// - Unmounted rows sit as raw `RowNode`s with no `LevelRow` allocation until
//   read (e.g. scrolled into view).
// - An unchanged `RowNode` reference always resolves to the same `LevelRow` object.
// - `RowSequence` tracks only list structure (order, count, kind, variant) and
//   keeps its reference across value-only updates so list/virtualizer views do
//   not re-render when only cell values change.
//
// Sections: Types, Constructors, Reads, Updates, Internal.

import { NodeArrangement, NodeTable } from "../node-table";
import {
  capabilitiesFor,
  LevelPath,
  namespaceFor,
  RowId,
  type LevelRow,
  type RowKind,
  type RowsChange,
  type NodeBackedLevelRow,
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
  const listing: RowListing = { path, nodes: NodeTable.NO_NODES, rowByNode: new WeakMap() };
  return { listing, sequence: { listing } };
}

// ============================================================================
// Reads
// ============================================================================

/** The `RowRef` of each row, in order, without their values. */
export function sequence(rows: ListedRows): RowSequence {
  return rows.sequence;
}

/** How many rows are listed. */
export function count(rows: ListedRows | RowSequence): number {
  return NodeTable.nodeCount(rows.listing.nodes);
}

/** The listed row with `rowId`, or undefined when it is not listed. */
export function byId(rows: ListedRows, rowId: RowId): LevelRow | undefined {
  const { listing } = rows;
  const node = NodeTable.nodeAt(listing.nodes, NodeTable.positionOf(listing.nodes, RowId.rowKey(rowId)));
  const row = node && levelRowOf(listing, node);
  return row?.id === rowId ? row : undefined;
}

/** The rows from position `from` up to `to`, with their values. */
export function between(rows: ListedRows, from: number, to: number): readonly LevelRow[] {
  return readRange(rows.listing, from, to, (row) => row);
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function refsBetween(rowSequence: RowSequence, from: number, to: number): readonly RowRef[] {
  return readRange(rowSequence.listing, from, to, ({ id, kind, variant }) => ({ id, renderKey: id, kind, variant }));
}

/** The ids of `candidates` that are listed, or with "all" of every row, in the order they are. */
export function idsAmong(rows: ListedRows, candidates: readonly RowId[] | "all"): readonly RowId[] {
  if (candidates === "all") return between(rows, 0, count(rows)).map(({ id }) => id);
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
 * - No changes: returns the same `ListedRows` with `change: null`.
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
  const { path, nodes: previous, rowByNode } = rows.listing;
  let nodes: NodeTable | NodeArrangement;
  if (NodeTable.isNodeTable(incomingNodes) || NodeArrangement.isNodeArrangement(incomingNodes)) nodes = incomingNodes;
  else {
    const made = NodeTable.create(incomingNodes, { previous: NodeTable.isNodeTable(previous) ? previous : undefined, label: formatPath(path) });
    if (!made.ok) return { ok: false, error: new Error(made.problem) };
    nodes = made.table;
  }

  const change = NodeTable.nodeTableChange(previous, nodes);
  if (change === null) return { ok: true, rows, change };
  const listing: RowListing = { path, nodes, rowByNode };
  if (change.kind === "sequence") {
    return { ok: true, rows: { listing, sequence: { listing } }, change };
  }
  const { positions } = change;
  const rowIds = positions === "all" ? positions : positions.map((position) => rowIdOf(path, NodeTable.nodeAt(nodes, position)!));
  return { ok: true, rows: { listing, sequence: rows.sequence }, change: { kind: "values", rowIds } };
}

// ============================================================================
// Internal
// ============================================================================

/** The rows made so far, for as long as their nodes are in use, so that reading one again gives the same object. */
type RowByNode = WeakMap<RowNode, NodeBackedLevelRow>;

type RowListing = {
  readonly path: LevelPath;
  readonly nodes: NodeTable | NodeArrangement;
  readonly rowByNode: RowByNode;
};

/** Where a row is listed, or -1 when it is not. */
function rowPosition({ path, nodes }: RowListing, rowId: RowId): number {
  const position = NodeTable.positionOf(nodes, RowId.rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return position >= 0 && rowIdOf(path, NodeTable.nodeAt(nodes, position)!) === rowId ? position : -1;
}

function readRange<T>(
  listing: RowListing,
  from: number,
  to: number,
  read: (row: LevelRow) => T,
): readonly T[] {
  const found: T[] = [];
  const end = Math.min(to, NodeTable.nodeCount(listing.nodes));
  for (let position = Math.max(0, from); position < end; position++) {
    found.push(read(levelRowOf(listing, NodeTable.nodeAt(listing.nodes, position)!)));
  }
  return found;
}

function levelRowOf({ path, rowByNode }: RowListing, node: RowNode): NodeBackedLevelRow {
  let row = rowByNode.get(node);
  if (row === undefined) {
    row = createLevelRow(rowIdOf(path, node), node);
    rowByNode.set(node, row);
  }
  return row;
}

function kindOf(node: RowNode): NodeBackedLevelRow["kind"] {
  return node.kind ?? "record";
}

function rowIdOf(path: LevelPath, node: RowNode): RowId {
  return RowId.create(path, namespaceFor(kindOf(node)), node.rowKey);
}

function createLevelRow(rowId: RowId, node: RowNode): NodeBackedLevelRow {
  const kind = kindOf(node);
  return {
    kind,
    id: rowId,
    selectable: capabilitiesFor(kind).selectable,
    values: node.values,
    source: node,
    ...(node.variant !== undefined ? { variant: node.variant } : {}),
  };
}

/** Formats a level path for error messages: `orders (rowKey "1") > lines`. */
function formatPath(path: LevelPath): string {
  const above = LevelPath.parent(path);
  if (above === null) return LevelPath.levelName(path);
  return `${formatPath(above.parent)} (rowKey ${JSON.stringify(above.parentRowKey)}) > ${above.childLevelName}`;
}
