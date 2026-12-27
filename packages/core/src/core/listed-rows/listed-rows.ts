// Authoritative row store for a single grid level, backed by the `NodeTable`
// or `NodeArrangement` from its data source.
//
// A level lists its own rows, in the data source's order, then its new rows, in
// the order they were made, then its entry row, if it offers one: the blank row
// that a new row is typed into. So a position below the count of own rows is an
// own row, and one above it is a row of `newRows`. None of the new rows is listed
// before an answer has loaded the level: they must not look like all it has.
//
// Some of its own rows may be hidden: the deeper rows that follow a row are under
// it, and are not listed while it is collapsed (`outline.ts` in `node-table`). They
// stay loaded, so what is open under them stays too, and they come back as they
// were. One rule says which rows a function answers for:
//
// - Asked by id or by key, every loaded row: `byId`, `pendingCellAt`.
// - Asked by position, the listed ones: `count`, `positionOf`, `between`.
//
// Which rows are expanded is not kept here. It is passed to what may change which
// are listed, as `IsExpanded`. While none is hidden, `loaded` and the listed own
// rows are one object, so a level that is not a tree pays nothing for this. New
// rows and the entry row are under no row, and are always listed.
//
// `ListedRows` holds every row loaded for the level as the nodes it came as,
// while the UI only mounts and subscribes to the rows currently in view
// (reading them from here on demand):
// - `byId` and `between` make a `LevelRow` afresh on each read. Its `source`,
//   the node the row came as or its `DraftRow`, stays the same object while the
//   row is unchanged.
// - `RowSequence` tracks only list structure (order, count, kind, variant) and
//   keeps its reference across value-only updates so list/virtualizer views do
//   not re-render when only cell values change.
//
// The level's own rows are what the data source gave, with the saves it has
// confirmed since (`putSaved`). They are kept apart from the user's writes that
// are not saved: those are `pending` and `newRows`, which `replacePending` takes
// from Data sync, and every read of a row gives the own row with its pending
// values in it. So a save that is refused, or a write that is taken back, has
// nothing to undo. A row whose remove is not saved is listed as any other, with a
// mark (`pendingRowAt`), and goes when the data source confirms the remove. The
// rows with pending values are made when either side changes and not at each
// read, since a node is the same object while its row is unchanged. A change
// makes again only the rows it names. A paste has a commit, and so an answer, for
// each of its rows: if each answer went through every row that is pending, the
// cost of a paste would grow with its square.
//
// One row may be listed that the last answer does not have: the one that the cursor
// stays on (`rowKeyListedForCursor`). An answer comes at any moment, also while the
// user types in a cell. If the cursor's row went then, the cursor would go to
// another row, and the next key would write there. What happens instead:
//
// 1. The user sets an order to "Shipped" in a list of the pending ones, and goes on
//    typing in its next cell.
// 2. The save is confirmed, the level is fetched again, and the answer leaves the
//    order out.
// 3. `replaceNodes` is told that the cursor stays on that row, and puts it among the
//    rows that came, as it last was. It is one of the own rows like any other: it is
//    written to, takes its saves, and holds the levels under it. Each later answer
//    that leaves it out does the same, and one that has it ends this.
// 4. The cursor leaves the row, and `removeRowListedForCursor` takes it out.
//
// Sections: Types, Constructors, Reads, Updates, Internal.

import {
  hasRowsUnder,
  NodeArrangement,
  NodeTable,
  rowsAbove,
  withoutRowsUnderCollapsed,
  withSameRowsLeftOut,
} from "../node-table";
import {
  canHoldCursor,
  capabilitiesFor,
  createDraftLevelRow,
  createLevelRow,
  depthOf,
  LevelPath,
  namespaceFor,
  PMap,
  RowId,
  rowKindOf,
  SomeRows,
  type ColId,
  type DraftRow,
  type LevelRow,
  type NodeUpdate,
  type PendingCell,
  type PendingRow,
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
  /**
   * The level's own rows with the hidden ones, or null until an answer has brought
   * them. While none is hidden it is the same object as `listing.nodes`.
   */
  readonly loaded: NodeTable | NodeArrangement | null;
  /** The level's own rows that are listed, and its new ones. */
  readonly listing: RowListing;
  readonly sequence: RowSequence;
  /** What the level's writes that are not saved do to its own rows, whether or not it lists them. */
  readonly pending: Pick<PendingWrites, "cells" | "removes">;
  /**
   * The own row that the last answer left out, and that is listed only because the
   * cursor is on it, or in a level under it. Null when there is none.
   */
  readonly rowKeyListedForCursor: RowKey | null;
  /** Each loaded row that has a pending cell, with the pending values in it: the same object while they and the own row are. */
  readonly nodesWithPending: PMap<RowKey, RowNode>;
};

/**
 * The `RowRef` of each row, in order, without their values: the same object
 * until a row comes, goes or moves, becomes another kind or variant, stands at
 * another depth, or is hidden or listed again. By convention, only the functions
 * here read its fields.
 */
export type RowSequence = {
  /** As they were when the sequence last changed, so the values in them may be old. */
  readonly listing: RowListing;
};

export type RowRef = {
  readonly id: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

/** Whether the rows under a row are listed, asked of a row that has some. "every" when they are under each, so that no row need be asked. */
export type IsExpanded = "every" | ((rowId: RowId) => boolean);

/** The next rows, and how they differ from those before, or null when nothing did, and then `rows` is the same object. */
export type ListedRowsTransition = { readonly rows: ListedRows; readonly change: RowsChange | null };

export type ReplaceNodesResult =
  | ({ readonly ok: true } & ListedRowsTransition)
  /** The grid cannot show what came. */
  | { readonly ok: false; readonly error: Error };

// ============================================================================
// Constructors
// ============================================================================

/**
 * The listed rows of the level at `path`, before any have come. `pending` is what
 * its writes that are not saved will do to them: it may have some from when it was
 * open before. `entryRowKey` is the key of its entry row, which `createDraftKey`
 * made, or null for a level that offers none.
 */
export function create(
  path: LevelPath,
  pending: PendingWrites = NO_PENDING,
  entryRowKey: RowKey | null = null,
): ListedRows {
  const newRows = entryRowKey === null ? pending.drafts : [...pending.drafts, createEntryRow(entryRowKey)];
  const listing: RowListing = { path, nodes: null, newRows };
  return {
    loaded: null,
    listing,
    sequence: { listing },
    pending,
    rowKeyListedForCursor: null,
    nodesWithPending: PMap.empty(),
  };
}

// ============================================================================
// Reads
// ============================================================================

/** The `RowRef` of each row, in order, without their values. */
export function sequence(rows: ListedRows): RowSequence {
  return rows.sequence;
}

/** Whether an answer has ever brought the level's own rows, which may be none. */
export function isLoaded(rows: ListedRows): boolean {
  return rows.loaded !== null;
}

/** How many rows are listed. */
export function count({ listing }: ListedRows | RowSequence): number {
  return listing.nodes === null ? 0 : NodeTable.count(listing.nodes) + listing.newRows.length;
}

/** The key of the entry row, or null when the level offers none, or its entry row became a new row and `setEntryRowKey` has given no key for the next. */
export function entryRowKey(rows: ListedRows): RowKey | null {
  return entryRowOf(rows.listing)?.rowKey ?? null;
}

/** The write to a cell of the row `rowId` that is not saved, which says whether it is being saved or why it failed; undefined when there is none. */
export function pendingCellAt(rows: ListedRows, rowId: RowId, colId: ColId): PendingCell | undefined {
  return rows.pending.cells.get(RowId.rowKey(rowId))?.get(colId);
}

/** The remove of the own row `rowId`, or the insert of the new row it is, that is not saved: whether it is being saved or why it failed. Undefined when there is none, and for a new row that was not submitted. */
export function pendingRowAt(rows: ListedRows, rowId: RowId): PendingRow | undefined {
  const rowKey = RowId.rowKey(rowId);
  const newRow = rows.listing.newRows.find((each) => each.rowKey === rowKey);
  if (!newRow) return rows.pending.removes.get(rowKey);
  const { writeId, state } = newRow;
  return writeId === null || state.status === "editing" ? undefined : { writeId, state };
}

/** Whether the row `rowId` is being saved as a whole, as a new row or for its remove. It takes no edit, and no second save or remove, until that is answered. */
export function isRowBeingSaved(rows: ListedRows, rowId: RowId): boolean {
  return pendingRowAt(rows, rowId)?.state.status === "saving";
}

/** Zero-based index of `rowId` in `rows`, or -1 if it is not listed. */
export function positionOf({ listing }: ListedRows, rowId: RowId): number {
  const position = positionOfKey(listing, RowId.rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return refAt(listing, position)?.id === rowId ? position : -1;
}

/** The row with `rowId`, listed or hidden, with its pending values, or undefined when the level has none. */
export function byId(rows: ListedRows, rowId: RowId): LevelRow | undefined {
  const every = withEveryRowListed(rows);
  return rowAt(every, positionOf(every, rowId));
}

/** The row with `rowKey`, listed or hidden, of whichever kind: a key is unique in its level. */
export function byKey(rows: ListedRows, rowKey: RowKey): LevelRow | undefined {
  const every = withEveryRowListed(rows);
  return rowAt(every, positionOfKey(every.listing, rowKey));
}

/** The row that the last answer left out, and that is listed until the cursor leaves it, or null when there is none. */
export function rowKeyListedForCursor(rows: ListedRows): RowKey | null {
  return rows.rowKeyListedForCursor;
}

/** Whether a collapsed row hides any row of the level. */
export function hasHiddenRows(rows: ListedRows): boolean {
  return rows.loaded !== rows.listing.nodes;
}

/** Whether the level has the row `rowId`, and a collapsed row hides it. */
export function isHidden(rows: ListedRows, rowId: RowId): boolean {
  if (!hasHiddenRows(rows)) return false;
  return positionOf(rows, rowId) < 0 && positionOf(withEveryRowListed(rows), rowId) >= 0;
}

/** The row that hides `rowId`, the nearest listed one above it, or undefined when it is not hidden. */
export function rowIdHiding(rows: ListedRows, rowId: RowId): RowId | undefined {
  if (!isHidden(rows, rowId)) return undefined;
  const { listing } = withEveryRowListed(rows);
  let position = positionOfKey(listing, RowId.rowKey(rowId));
  let above: RowId | undefined;
  do above = refAt(listing, --position)?.id;
  while (above !== undefined && positionOf(rows, above) < 0);
  return above;
}

/** The rows that `rowId` is under, nearest first, whether listed or hidden, but for those of a kind that never hides any. */
export function rowIdsAbove(rows: ListedRows, rowId: RowId): readonly RowId[] {
  const own = loadedNodesOf(rows);
  const position = NodeTable.positionOf(own, RowId.rowKey(rowId));
  if (position < 0) return [];
  return rowsAbove(own, position)
    .filter(canBeExpanded)
    .map((node) => rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey));
}

/**
 * Whether the row `rowId`, listed or hidden, can be expanded and collapsed: rows are
 * under it, and it is not of a kind that never hides any, such as a summary.
 */
export function canExpandRow(rows: ListedRows, rowId: RowId): boolean {
  const own = loadedNodesOf(rows);
  const position = NodeTable.positionOf(own, RowId.rowKey(rowId));
  const node = NodeTable.at(own, position);
  return node !== undefined && canBeExpanded(node) && hasRowsUnder(own, position);
}

/** `rows` as they would be listed with every row expanded, for reading its loaded rows by position. */
export function withEveryRowListed(rows: ListedRows): ListedRows {
  const { loaded, listing } = rows;
  return hasHiddenRows(rows) ? { ...rows, listing: { ...listing, nodes: loaded } } : rows;
}

/** The rows from position `from` up to `to`, with their values. */
export function between(rows: ListedRows, from: number, to: number): readonly LevelRow[] {
  return readRange(rows, from, to, (position) => rowAt(rows, position)!);
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function refsBetween(rowSequence: RowSequence, from: number, to: number): readonly RowRef[] {
  return readRange(rowSequence, from, to, (position) => refAt(rowSequence.listing, position)!);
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
  const towards = direction === "down" ? 1 : -1;
  for (let next = position; ; next += towards) {
    const ref = refAt(rows.listing, next);
    if (ref === undefined) return undefined;
    if (canHoldCursor(ref.kind, at)) return ref.id;
  }
}

/** The ids of `candidates` that are listed, or with "all" of every row, in the order they are. */
export function idsAmong(rows: ListedRows, candidates: SomeRows<RowId>): readonly RowId[] {
  if (candidates === "all") return readRange(rows, 0, count(rows), (position) => refAt(rows.listing, position)!.id);
  return candidates
    .map((rowId) => ({ rowId, position: positionOf(rows, rowId) }))
    .filter(({ position }) => position >= 0)
    .sort((a, b) => a.position - b.position)
    .map(({ rowId }) => rowId);
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Replaces the level's own rows with `incomingNodes` (a raw `RowNode[]`,
 * `NodeTable`, or `NodeArrangement` from the data source) and returns the
 * minimal `RowsChange` invalidation signal for downstream subscribers.
 * `savedMeanwhile` are the saves confirmed since the nodes were asked for, oldest
 * first: they are put on the nodes, which may have been read before them. The
 * pending writes stay, over the rows that came, and so do the new rows below them.
 * The rows that `isExpanded` hides are not listed. It is asked only when rows came,
 * went or moved: with other values alone, the same rows are left out as before.
 *
 * `rowKeyCursorStaysOn` is the row that the cursor is to be on after this too, or
 * the one above the level it is in, so it is listed whether or not the answer has
 * it. If the answer leaves it out, it is put back as it last was
 * (`withRowCursorStaysOn`) and is the `rowKeyListedForCursor` until the cursor
 * leaves it or an answer has it again. Null when no row has to stay.
 *
 * Diffing is by `RowNode` reference identity (`===`), not deep value equality:
 * - No changes: returns the same `ListedRows` with `change: null`. A first
 *   answer with no rows is a change, since the level is loaded from then on:
 *   `sequence` when it has new rows, which are listed from then on too, and
 *   otherwise `values` that names none.
 * - Same rows in the same positions with new `RowNode` references (e.g. an
 *   in-memory edit or a fresh REST response): preserves `rows.sequence` and
 *   returns `{ kind: "values", rowIds }` as an invalidation signal. When many
 *   rows change, `rowIds` collapses to `"all"` rather than listing every ID—the
 *   outer store only notifies currently mounted row subscribers to re-read
 *   their values, while unmounted rows stay untouched until read.
 * - Rows added, removed, reordered, or changed in `kind`, `variant` or `depth`,
 *   hidden ones too: builds a new `RowSequence` and returns `{ kind: "sequence" }`.
 */
export function replaceNodes(
  rows: ListedRows,
  incomingNodes: unknown,
  savedMeanwhile: readonly Saved[],
  isExpanded: IsExpanded,
  rowKeyCursorStaysOn: RowKey | null,
): ReplaceNodesResult {
  const { path } = rows.listing;
  const previous = loadedNodesOf(rows);
  let nodes: NodeTable | NodeArrangement;
  if (NodeTable.is(incomingNodes) || NodeArrangement.is(incomingNodes)) nodes = incomingNodes;
  else {
    const made = NodeTable.create(incomingNodes, {
      previous: NodeTable.is(previous) ? previous : undefined,
      label: formatPath(path),
    });
    if (!made.ok) return { ok: false, error: new Error(made.problem) };
    nodes = made.table;
  }

  const answered = savedMeanwhile.reduce(withSaved, nodes);
  const loaded =
    rowKeyCursorStaysOn === null ? answered : withRowCursorStaysOn(answered, previous, rowKeyCursorStaysOn);
  const replaced = replaceOwnRows(rows, loaded, isExpanded);
  return { ok: true, ...setRowKeyListedForCursor(replaced, loaded === answered ? null : rowKeyCursorStaysOn) };
}

/** Lists the own rows that `isExpanded` does not hide, after a row was expanded or collapsed. One pass over the level's rows. */
export function relist(rows: ListedRows, isExpanded: IsExpanded): ListedRowsTransition {
  const { loaded, listing } = rows;
  if (loaded === null) return { rows, change: null };
  const nodes = expandedNodesOf(listing.path, loaded, isExpanded);
  // Expanding a row that is itself hidden lists none.
  if (NodeTable.change(nodesOf(listing), nodes) === null) return { rows, change: null };
  const next: RowListing = { ...listing, nodes };
  return { rows: { ...rows, listing: next, sequence: { listing: next } }, change: { kind: "sequence" } };
}

/**
 * Puts a save that the data source confirmed into the level's own rows.
 * - Values: the row holds its place, also where the data source sorts or filters,
 *   until the next answer.
 * - A new row goes to the end of the own rows, or where the data source's sort
 *   puts it, and stands at the top whatever depth its node has: with the depth of
 *   its group it would seem to belong to the last one, and be hidden with it. The
 *   next answer places it. If a fetch has read the row already, it takes that one's
 *   place and depth. `replacePending` takes the draft it was from the new rows.
 * - A removed row goes, and no other row with it. Those that were under it are then
 *   under the row above, if they are deeper, until the next answer.
 *
 * A row the level does not list is left alone, and so is a level that no answer
 * has loaded: one saved row must not look like all it has. Nothing is lost by
 * either, since the fetch that brings the row brings the save. No chrome rows are
 * kept here yet, so saves of those are left out.
 */
export function putSaved(rows: ListedRows, saved: Saved, isExpanded: IsExpanded): ListedRowsTransition {
  const { loaded } = rows;
  if (loaded === null) return { rows, change: null };
  const replaced = replaceOwnRows(rows, withSaved(loaded, saved), isExpanded);
  const isRowListedForCursor = saved.kind === "remove" && saved.rowKey === rows.rowKeyListedForCursor;
  return isRowListedForCursor ? setRowKeyListedForCursor(replaced, null) : replaced;
}

/** Takes out the row that is listed only for the cursor, once the cursor has left it: the level then lists what the last answer has. */
export function removeRowListedForCursor(rows: ListedRows, isExpanded: IsExpanded): ListedRowsTransition {
  const rowKey = rows.rowKeyListedForCursor;
  return rowKey === null
    ? { rows, change: null }
    : putSaved(rows, { kind: "remove", path: rows.listing.path, rowKey }, isExpanded);
}

/**
 * Takes what the level's writes that are not saved do to its rows, in place of
 * what it had. `changedRowKeys` are the rows whose writes are not as they were:
 * only those are looked at, and a row left out would keep its old values.
 *
 * The change is `sequence` when a new row came or went. Otherwise it names each of
 * `changedRowKeys` that is loaded and has another value or write mark, in a cell or
 * as a whole, or none when there is no such row.
 *
 * A new row that has the entry row's key is what that row became: the entry row is
 * not listed again until `setEntryRowKey` gives it another key.
 */
export function replacePending(
  rows: ListedRows,
  pending: PendingWrites,
  changedRowKeys: ReadonlySet<RowKey>,
): ListedRowsTransition {
  const { cells, removes, drafts } = pending;
  const entryRow = entryRowOf(rows.listing);
  const isEntryRowKept = entryRow && !drafts.some(({ rowKey }) => rowKey === entryRow.rowKey);
  const replaced = replaceNewRows(rows, isEntryRowKept ? [...drafts, entryRow] : drafts);
  const next = withNodesRemade(rows, { ...replaced.rows, pending: { cells, removes } }, changedRowKeys);
  if (replaced.change?.kind === "sequence") return { rows: next, change: replaced.change };

  const rowIds: RowId[] = [];
  const { listing: listingBefore } = withEveryRowListed(rows);
  const { listing } = withEveryRowListed(next);
  for (const rowKey of changedRowKeys) {
    const position = positionOfKey(listing, rowKey);
    const row = refAt(listing, position);
    const hasSameMarks =
      hasSameCells(rows.pending.cells.get(rowKey), cells.get(rowKey)) &&
      hasSameWrite(rows.pending.removes.get(rowKey), removes.get(rowKey));
    const hasSameNewRow = newRowAt(listingBefore, position) === newRowAt(listing, position);
    if (row && !(hasSameMarks && hasSameNewRow)) rowIds.push(row.id);
  }
  return { rows: next, change: { kind: "values", rowIds } };
}

/** Lists the entry row under `rowKey`, which `createDraftKey` made, once the one it was has become a new row. */
export function setEntryRowKey(rows: ListedRows, rowKey: RowKey): ListedRowsTransition {
  if (entryRowKey(rows) === rowKey) return { rows, change: null };
  const newRows = rows.listing.newRows.filter(({ writeId }) => writeId !== null);
  return replaceNewRows(rows, [...newRows, createEntryRow(rowKey)]);
}

// ============================================================================
// Internal
// ============================================================================

type RowListing = {
  readonly path: LevelPath;
  /** The own rows that no collapsed row hides, or null until an answer has brought them. */
  readonly nodes: NodeTable | NodeArrangement | null;
  /** The rows that are not saved, in the order they were made, then the entry row, which is the one that no write holds. They are listed below the own rows once those have come. */
  readonly newRows: readonly DraftRow[];
};

type RowCells = ReadonlyMap<ColId, PendingCell>;

const NO_CELLS: RowCells = new Map();
const NO_PENDING: PendingWrites = { cells: new Map(), removes: new Map(), drafts: [] };

/** `rows` with `loaded` as its own rows, less those that `isExpanded` hides, and how they differ from those it had. */
function replaceOwnRows(
  rows: ListedRows,
  loaded: NodeTable | NodeArrangement,
  isExpanded: IsExpanded,
): ListedRowsTransition {
  const { path, newRows } = rows.listing;
  const change = NodeTable.change(loadedNodesOf(rows), loaded);
  if (change === null && isLoaded(rows)) return { rows, change };
  const sameLeftOut =
    change?.kind === "values" && withSameRowsLeftOut(loaded, loadedNodesOf(rows), nodesOf(rows.listing));
  const listing: RowListing = { path, nodes: sameLeftOut || expandedNodesOf(path, loaded, isExpanded), newRows };
  const pendingRowKeys = rows.pending.cells.keys();
  // The first answer lists the new rows too, whatever it brings.
  if (change?.kind === "sequence" || (change === null && newRows.length > 0))
    return {
      rows: withNodesRemade(rows, { ...rows, loaded, listing, sequence: { listing } }, pendingRowKeys),
      change: { kind: "sequence" },
    };
  if (change === null) return { rows: { ...rows, loaded, listing }, change: { kind: "values", rowIds: [] } }; // Loaded, with no rows.
  const changed = SomeRows.map(change.positions, (position) => NodeTable.at(loaded, position)!);
  return {
    rows: withNodesRemade(
      rows,
      { ...rows, loaded, listing },
      changed === "all" ? pendingRowKeys : changed.map(({ rowKey }) => rowKey),
    ),
    change: { kind: "values", rowIds: SomeRows.map(changed, (node) => rowIdOf(path, rowKindOf(node), node.rowKey)) },
  };
}

/**
 * `answered`, or, when it leaves out the row that the cursor stays on, `answered`
 * with that row as it was in `previous`. It stands before the first of the rows
 * below it there that came again, or last. Its depth puts it under the nearest of
 * the rows above it that came again: when its heading went with it, it must not
 * seem to belong to the group before.
 */
function withRowCursorStaysOn(
  answered: NodeTable | NodeArrangement,
  previous: NodeTable | NodeArrangement,
  rowKeyCursorStaysOn: RowKey,
): NodeTable | NodeArrangement {
  const positionBefore = NodeTable.positionOf(previous, rowKeyCursorStaysOn);
  const node = NodeTable.at(previous, positionBefore);
  if (node === undefined || nodeWithKey(answered, rowKeyCursorStaysOn)) return answered;

  let position = -1;
  for (let next = positionBefore + 1; position < 0; next++) {
    const nodeBelow = NodeTable.at(previous, next);
    position = nodeBelow ? NodeTable.positionOf(answered, nodeBelow.rowKey) : NodeTable.count(answered);
  }
  const [above] = rowsAbove(previous, positionBefore).flatMap(({ rowKey }) => nodeWithKey(answered, rowKey) ?? []);
  return NodeTable.withRowBefore(answered, position, withDepth(node, above ? depthOf(above) + 1 : 0));
}

/** `replaced` with `rowKey` as the row it lists only for the cursor. The change names a row that begins or ceases to be that one, since its view says so. */
function setRowKeyListedForCursor(replaced: ListedRowsTransition, rowKey: RowKey | null): ListedRowsTransition {
  const { rows, change } = replaced;
  if (rows.rowKeyListedForCursor === rowKey) return replaced;
  const next: ListedRows = { ...rows, rowKeyListedForCursor: rowKey };
  if (change?.kind === "sequence" || change?.rowIds === "all") return { rows: next, change };
  const rowIds = new Set(change?.rowIds);
  for (const each of [rows.rowKeyListedForCursor, rowKey]) {
    const row = each === null ? undefined : byKey(next, each);
    if (row) rowIds.add(row.id);
  }
  return { rows: next, change: { kind: "values", rowIds: [...rowIds] } };
}

/** `rows` with `newRows` below its own. One that is as it was stays the same object. The change is `sequence` when a listed one came or went, and otherwise names none: which have other values is for the caller to say. */
function replaceNewRows(rows: ListedRows, newRows: readonly DraftRow[]): ListedRowsTransition {
  const { listing } = rows;
  const before = new Map(listing.newRows.map((row) => [row.rowKey, row]));
  const kept = newRows.map((row) => {
    const rowBefore = before.get(row.rowKey);
    return rowBefore && isSameNewRow(rowBefore, row) ? rowBefore : row;
  });
  const next: RowListing = { ...listing, newRows: kept };
  const isInPlace =
    kept.length === listing.newRows.length &&
    kept.every(({ rowKey }, index) => rowKey === listing.newRows[index].rowKey);
  if (isInPlace || !isLoaded(rows)) return { rows: { ...rows, listing: next }, change: { kind: "values", rowIds: [] } };
  return { rows: { ...rows, listing: next, sequence: { listing: next } }, change: { kind: "sequence" } };
}

function createEntryRow(rowKey: RowKey): DraftRow {
  return { rowKey, writeId: null, values: {}, state: { status: "editing" } };
}

function entryRowOf({ newRows }: RowListing): DraftRow | undefined {
  const last = newRows.at(-1);
  return last?.writeId === null ? last : undefined;
}

/** Whether two states of one new row are alike. Data sync gives the same `values` and `state` objects while they are. */
function isSameNewRow(before: DraftRow, after: DraftRow): boolean {
  return before.writeId === after.writeId && before.values === after.values && before.state === after.state;
}

/** `after`, which comes after `before`, with its rows `rowKeys` made again where they have pending values. One that is as it was stays the same object. */
function withNodesRemade(before: ListedRows, after: ListedRows, rowKeys: Iterable<RowKey>): ListedRows {
  let { nodesWithPending } = before;
  for (const rowKey of rowKeys) {
    const cells = after.pending.cells.get(rowKey);
    const node = cells && nodeWithKey(loadedNodesOf(after), rowKey);
    if (!node) {
      nodesWithPending = nodesWithPending.delete(rowKey);
      continue;
    }
    const isAsBefore =
      node === nodeWithKey(loadedNodesOf(before), rowKey) && hasSameValues(before.pending.cells.get(rowKey), cells);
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
  return hasSameValues(before, after) && [...after].every(([colId, cell]) => hasSameWrite(before.get(colId), cell));
}

/** Whether the pending cell or row, or none, is the same write, which stands where it did. */
function hasSameWrite(before: PendingCell | PendingRow | undefined, after: PendingCell | PendingRow | undefined) {
  return before?.writeId === after?.writeId && before?.state === after?.state;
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

/** `nodes` with `saved` in them, where a row that was there holds its place; the same object when it says nothing new of them. */
function withSaved(nodes: NodeTable | NodeArrangement, saved: Saved): NodeTable | NodeArrangement {
  const table = NodeTable.is(nodes) ? nodes : NodeArrangement.tableOf(nodes);
  const update = updateOfSaved(table, saved);
  if (update === null) return nodes;
  const updated = NodeTable.update(table, [update]);
  if (!updated.ok) throw new Error(updated.problem);
  return NodeTable.is(nodes) ? updated.table : NodeArrangement.withTableHoldingPlace(nodes, updated.table);
}

/** What `saved` does to `table`, or null when that is nothing. */
function updateOfSaved(table: NodeTable, saved: Saved): NodeUpdate | null {
  switch (saved.kind) {
    case "values": {
      const node = nodeWithKey(table, saved.rowKey);
      if (!node || Object.entries(saved.values).every(([colId, value]) => Object.is(node.values[colId], value)))
        return null;
      return { kind: "replace", node: { ...node, values: { ...node.values, ...saved.values } } };
    }
    case "insert": {
      const read = nodeWithKey(table, saved.node.rowKey);
      return { kind: read ? "replace" : "insert", node: withDepth(saved.node, read ? depthOf(read) : 0) };
    }
    case "remove":
      return nodeWithKey(table, saved.rowKey) ? { kind: "remove", rowKey: saved.rowKey } : null;
    case "chromeRows":
      return null;
  }
}

/** `node` at `depth`: the same object when it stands there. */
function withDepth(node: RowNode, depth: number): RowNode {
  return depthOf(node) === depth ? node : { ...node, depth };
}

/** The row with `rowKey` among `nodes`, of whichever kind. */
function nodeWithKey(nodes: NodeTable | NodeArrangement, rowKey: RowKey): RowNode | undefined {
  return NodeTable.at(nodes, NodeTable.positionOf(nodes, rowKey));
}

/** `loaded` without the rows that a collapsed row hides. The same object when none is hidden, and no row is read when every one is expanded. */
function expandedNodesOf(
  path: LevelPath,
  loaded: NodeTable | NodeArrangement,
  isExpanded: IsExpanded,
): NodeTable | NodeArrangement {
  if (isExpanded === "every") return loaded;
  return withoutRowsUnderCollapsed(
    loaded,
    (node) => !canBeExpanded(node) || isExpanded(rowIdOf(path, rowKindOf(node), node.rowKey)),
  );
}

/** Whether rows under `node` can be hidden. A summary is only a row above them. */
function canBeExpanded(node: RowNode): boolean {
  return capabilitiesFor(rowKindOf(node)).expansion !== "none";
}

/** The own rows with the hidden ones, none before any have come. */
function loadedNodesOf({ loaded }: ListedRows): NodeTable | NodeArrangement {
  return loaded ?? NodeTable.NO_NODES;
}

/** The own rows of a listing, none before any have come. */
function nodesOf({ nodes }: RowListing): NodeTable | NodeArrangement {
  return nodes ?? NodeTable.NO_NODES;
}

/** The new row or entry row at `position`, or undefined when none is listed there. */
function newRowAt({ nodes, newRows }: RowListing, position: number): DraftRow | undefined {
  return nodes === null ? undefined : newRows[position - NodeTable.count(nodes)];
}

/** Where the row with `rowKey` is listed, of whichever kind, or -1 when it is not. */
function positionOfKey({ nodes, newRows }: RowListing, rowKey: RowKey): number {
  if (nodes === null) return -1;
  const position = NodeTable.positionOf(nodes, rowKey);
  if (position >= 0) return position;
  const index = newRows.findIndex((each) => each.rowKey === rowKey);
  return index >= 0 ? NodeTable.count(nodes) + index : -1;
}

function refAt(listing: RowListing, position: number): RowRef | undefined {
  const node = NodeTable.at(nodesOf(listing), position);
  const row = node ?? newRowAt(listing, position);
  if (!row) return undefined;
  const kind = node ? rowKindOf(node) : "draft";
  return { id: rowIdOf(listing.path, kind, row.rowKey), kind, variant: row.variant };
}

function rowAt(rows: ListedRows, position: number): LevelRow | undefined {
  const { listing } = rows;
  const node = NodeTable.at(nodesOf(listing), position);
  if (node) return createLevelRow(rowIdOf(listing.path, rowKindOf(node), node.rowKey), withPendingValues(rows, node));
  const newRow = newRowAt(listing, position);
  return newRow && createDraftLevelRow(rowIdOf(listing.path, "draft", newRow.rowKey), newRow);
}

/** What `readAt` gives of each listed position from `from` up to `to`. */
function readRange<Value>(
  rows: ListedRows | RowSequence,
  from: number,
  to: number,
  readAt: (position: number) => Value,
): readonly Value[] {
  const found: Value[] = [];
  const end = Math.min(to, count(rows));
  for (let position = Math.max(0, from); position < end; position++) found.push(readAt(position));
  return found;
}

function rowIdOf(path: LevelPath, kind: RowKind, rowKey: RowKey): RowId {
  return RowId.create(path, namespaceFor(kind), rowKey);
}

/** Formats a level path for error messages: `orders (rowKey "1") > lines`. */
function formatPath(path: LevelPath): string {
  const above = LevelPath.parent(path);
  if (above === null) return LevelPath.levelName(path);
  return `${formatPath(above.parentPath)} (rowKey ${JSON.stringify(above.parentRowKey)}) > ${above.childLevelName}`;
}
