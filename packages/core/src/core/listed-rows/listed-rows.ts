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
// The level's own rows are what the data source gave, with the saves it has
// confirmed since (`putSaved`). They are kept apart from the user's writes that
// are not saved: those are `pending`, which `drawPending` takes from Data sync,
// and every read of a row gives the own row with its pending values in it. So a
// save that is refused, or a write that is taken back, has nothing to undo. The
// rows with pending values are made when either side changes and not at each
// read, since a node is the same object while its row is unchanged. A change
// makes again only the rows it names. A paste has a commit, and so an answer, for
// each of its rows: if each answer went through every row that is pending, the
// cost of a paste would grow with its square.
//
// Sections: Types, Constructors, Reads, Updates, Internal.

import { NodeArrangement, NodeTable } from "../node-table";
import {
  canHoldCursor,
  createLevelRow,
  LevelPath,
  namespaceFor,
  PMap,
  RowId,
  rowKindOf,
  SomeRows,
  type ColId,
  type LevelRow,
  type PendingCell,
  type PendingWrites,
  type RowKey,
  type RowKind,
  type RowNode,
  type RowsChange,
  type Saved,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** The rows of a level, with their values. By convention, only the functions here read its fields or make a new one. */
export type ListedRows = {
  /** The level's own rows. */
  readonly listing: RowListing;
  readonly sequence: RowSequence;
  /** What the level's writes that are not saved do to its rows, whether or not it lists them. */
  readonly pending: PendingWrites;
  /** Each listed row that has a pending cell, with the pending values in it: the same object while they and the own row are. */
  readonly nodesWithPending: PMap<RowKey, RowNode>;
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

/** The next rows, and how they differ from those before, or null when nothing did, and then `rows` is the same object. */
export type ListedRowsTransition = { readonly rows: ListedRows; readonly change: RowsChange | null };

export type ReplaceNodesResult =
  | ({ readonly ok: true } & ListedRowsTransition)
  /** The grid cannot show what came. */
  | { readonly ok: false; readonly error: Error };

// ============================================================================
// Constructors
// ============================================================================

/** The listed rows of the level at `path`, before any have come. `pending` is what its writes that are not saved will do to them: it may have some from when it was open before. */
export function create(path: LevelPath, pending: PendingWrites = NO_PENDING): ListedRows {
  const listing: RowListing = { path, nodes: null };
  return { listing, sequence: { listing }, pending, nodesWithPending: PMap.empty() };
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

/** The node of the listed row with `rowId`, with its pending values, or undefined when it is not listed. The same object while the row is unchanged. */
export function nodeById(rows: ListedRows, rowId: RowId): RowNode | undefined {
  const { listing } = rows;
  const position = rowPosition(listing, rowId);
  return position >= 0 ? withPendingValues(rows, NodeTable.nodeAt(nodesOf(listing), position)!) : undefined;
}

/** `nodeById` of the listed row with `rowKey`, of whichever kind: a key is unique in its level. */
export function nodeByKey(rows: ListedRows, rowKey: RowKey): RowNode | undefined {
  const node = nodeWithKey(nodesOf(rows.listing), rowKey);
  return node && withPendingValues(rows, node);
}

/** The write to a cell of the row `rowId` that is not saved, which says whether it is being saved or why it failed; undefined when there is none. */
export function pendingCellAt(rows: ListedRows, rowId: RowId, colId: ColId): PendingCell | undefined {
  return rows.pending.cells.get(RowId.rowKey(rowId))?.get(colId);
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
  return readRange(rows.listing, from, to, (id, node) => createLevelRow(id, withPendingValues(rows, node)));
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function refsBetween(rowSequence: RowSequence, from: number, to: number): readonly RowRef[] {
  return readRange(rowSequence.listing, from, to, (id, node) => ({
    id,
    renderKey: id,
    kind: rowKindOf(node),
    variant: node.variant,
  }));
}

/**
 * Returns the ID of the nearest row that can hold a cell cursor (`"cell"`) or
 * whole-row cursor (`"row"`), starting at `position` and scanning `"down"` or
 * `"up"`. Returns `undefined` if no matching row exists in that direction.
 * Only inspects the rows it scans past.
 */
export function nearestCursorRowId(
  rows: ListedRows,
  position: number,
  direction: "down" | "up",
  at: "row" | "cell",
): RowId | undefined {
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
 * `savedMeanwhile` are the saves confirmed since the nodes were asked for, oldest
 * first: they are put on the nodes, which may have been read before them. The
 * pending writes stay, over the new rows.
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
export function replaceNodes(
  rows: ListedRows,
  incomingNodes: unknown,
  savedMeanwhile: readonly Saved[] = [],
): ReplaceNodesResult {
  const { path } = rows.listing;
  const previous = nodesOf(rows.listing);
  let nodes: NodeTable | NodeArrangement;
  if (NodeTable.isNodeTable(incomingNodes) || NodeArrangement.isNodeArrangement(incomingNodes)) nodes = incomingNodes;
  else {
    const made = NodeTable.create(incomingNodes, {
      previous: NodeTable.isNodeTable(previous) ? previous : undefined,
      label: formatPath(path),
    });
    if (!made.ok) return { ok: false, error: new Error(made.problem) };
    nodes = made.table;
  }

  return { ok: true, ...replaceListing(rows, savedMeanwhile.reduce(withSaved, nodes)) };
}

/**
 * Puts a save that the data source confirmed into the level's own rows. The row
 * holds its place, also where the data source sorts or filters, until the next
 * answer. A row the level does not list is left alone, and so is a level that no
 * answer has loaded: one saved row must not look like all it has. Nothing is
 * lost by either, since the fetch that brings the row brings the save.
 *
 * No command makes a new row or a remove yet, and no chrome rows are kept here,
 * so saves of those are left out.
 */
export function putSaved(rows: ListedRows, saved: Saved): ListedRowsTransition {
  const { nodes } = rows.listing;
  return nodes === null ? { rows, change: null } : replaceListing(rows, withSaved(nodes, saved));
}

/**
 * Takes what the level's writes that are not saved do to its rows, in place of
 * what it had. `changedRowKeys` are the rows whose writes are not as they were:
 * only those are looked at, and a row left out would keep its old values. The
 * change names each of them that is listed and has a cell whose value or write
 * mark is another, or none when there is no such row. A pending remove is kept
 * and changes no row, as no command makes one yet.
 */
export function drawPending(
  rows: ListedRows,
  pending: PendingWrites,
  changedRowKeys: ReadonlySet<RowKey>,
): ListedRowsTransition {
  const { listing } = rows;
  const rowIds: RowId[] = [];
  for (const rowKey of changedRowKeys) {
    const node = nodeWithKey(nodesOf(listing), rowKey);
    if (node && !hasSameCells(rows.pending.cells.get(rowKey), pending.cells.get(rowKey)))
      rowIds.push(rowIdOf(listing.path, node));
  }
  return { rows: withNodesRemade(rows, { ...rows, pending }, changedRowKeys), change: { kind: "values", rowIds } };
}

// ============================================================================
// Internal
// ============================================================================

type RowListing = {
  readonly path: LevelPath;
  /** Null until an answer has brought the level's rows. */
  readonly nodes: NodeTable | NodeArrangement | null;
};

type RowCells = ReadonlyMap<ColId, PendingCell>;

const NO_CELLS: RowCells = new Map();
const NO_PENDING: PendingWrites = { cells: new Map(), removes: new Map(), drafts: [] };

/** `rows` with `nodes` as its own rows, and how they differ from those it had. */
function replaceListing(rows: ListedRows, nodes: NodeTable | NodeArrangement): ListedRowsTransition {
  const { path } = rows.listing;
  const change = NodeTable.nodeTableChange(nodesOf(rows.listing), nodes);
  if (change === null && isLoaded(rows)) return { rows, change };
  const listing: RowListing = { path, nodes };
  if (change === null) return { rows: { ...rows, listing }, change: { kind: "values", rowIds: [] } }; // Loaded, with no rows.
  const pendingRowKeys = rows.pending.cells.keys();
  if (change.kind === "sequence")
    return { rows: withNodesRemade(rows, { ...rows, listing, sequence: { listing } }, pendingRowKeys), change };
  const changed = SomeRows.map(change.positions, (position) => NodeTable.nodeAt(nodes, position)!);
  return {
    rows: withNodesRemade(
      rows,
      { ...rows, listing },
      changed === "all" ? pendingRowKeys : changed.map(({ rowKey }) => rowKey),
    ),
    change: { kind: "values", rowIds: SomeRows.map(changed, (node) => rowIdOf(path, node)) },
  };
}

/** `after`, which comes after `before`, with its rows `rowKeys` made again where they have pending values. One that is as it was stays the same object. */
function withNodesRemade(before: ListedRows, after: ListedRows, rowKeys: Iterable<RowKey>): ListedRows {
  let { nodesWithPending } = before;
  for (const rowKey of rowKeys) {
    const cells = after.pending.cells.get(rowKey);
    const node = cells && nodeWithKey(nodesOf(after.listing), rowKey);
    if (!node) {
      nodesWithPending = nodesWithPending.delete(rowKey);
      continue;
    }
    const isAsBefore =
      node === nodeWithKey(nodesOf(before.listing), rowKey) && hasSameValues(before.pending.cells.get(rowKey), cells);
    nodesWithPending = nodesWithPending.set(
      rowKey,
      (isAsBefore && before.nodesWithPending.get(rowKey)) || withCells(node, cells),
    );
  }
  return { ...after, nodesWithPending };
}

function withCells(node: RowNode, cells: RowCells): RowNode {
  const values = { ...node.values };
  for (const [colId, { value }] of cells) values[colId] = value;
  return { ...node, values };
}

/** The row of `node`, one of its own, as it is read. */
function withPendingValues(rows: ListedRows, node: RowNode): RowNode {
  return rows.nodesWithPending.get(node.rowKey) ?? node;
}

/** Whether the pending cells of a row are the same writes, which stand where they did. */
function hasSameCells(before: RowCells = NO_CELLS, after: RowCells = NO_CELLS): boolean {
  return (
    hasSameValues(before, after) &&
    [...after].every(([colId, { writeId, state }]) => {
      const cell = before.get(colId);
      return cell?.writeId === writeId && cell.state === state;
    })
  );
}

function hasSameValues(before: RowCells = NO_CELLS, after: RowCells = NO_CELLS): boolean {
  return (
    before.size === after.size &&
    [...after].every(([colId, { value }]) => {
      const cell = before.get(colId);
      return cell !== undefined && Object.is(cell.value, value);
    })
  );
}

/** `nodes` with what `saved` says of one of their rows, which holds its place; the same object when it says nothing new of them. */
function withSaved(nodes: NodeTable | NodeArrangement, saved: Saved): NodeTable | NodeArrangement {
  switch (saved.kind) {
    case "values": {
      const node = nodeWithKey(nodes, saved.rowKey);
      if (!node || Object.entries(saved.values).every(([colId, value]) => Object.is(node.values[colId], value)))
        return nodes;
      const savedNode: RowNode = { ...node, values: { ...node.values, ...saved.values } };
      if (NodeTable.isNodeTable(nodes)) return withNode(nodes, savedNode);
      return NodeArrangement.withTableHoldingPlace(nodes, withNode(NodeArrangement.tableOf(nodes), savedNode));
    }
    case "insert":
    case "remove":
    case "chromeRows":
      return nodes;
  }
}

/** `table` with `node` in place of the row with its key, which is there. */
function withNode(table: NodeTable, node: RowNode): NodeTable {
  const updated = NodeTable.updateNodes(table, [{ do: "replace", node }]);
  if (!updated.ok) throw new Error(updated.problem);
  return updated.table;
}

/** The row with `rowKey` among `nodes`, of whichever kind. */
function nodeWithKey(nodes: NodeTable | NodeArrangement, rowKey: RowKey): RowNode | undefined {
  return NodeTable.nodeAt(nodes, NodeTable.positionOf(nodes, rowKey));
}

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

function readRange<Value>(
  listing: RowListing,
  from: number,
  to: number,
  read: (rowId: RowId, node: RowNode) => Value,
): readonly Value[] {
  const { path } = listing;
  const nodes = nodesOf(listing);
  const found: Value[] = [];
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
