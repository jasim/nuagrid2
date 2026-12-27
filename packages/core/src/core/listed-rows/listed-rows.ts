// The rows of one open level. Its own rows are those the data source gave.
//
//   loaded            every own row, with the saves confirmed since it came
//   listing.nodes     the own rows, less those under a collapsed row
//   listing.draftRows rows that are not saved yet, then the entry row: the blank
//                     row that a new row is typed into
//   pending           edits and removes of own rows that are not saved. A row whose
//                     remove is not saved stays listed
//   nodesWithPending  the own rows that have such edits, with the edits in them
//   sequence          changes only when rows come, go or move, so that an edit of
//                     a value does not draw the list again
//
// The level lists `listing.nodes` and then `listing.draftRows`, and positions count
// through both. Before the first answer it lists nothing, not even new rows: they
// would look like all that the level has.
//
// `byId` and `byKey` find hidden rows too. `count`, `positionOf`, `between` and
// the others that deal in positions know only the listed ones.
//
// Edits are never put in `loaded` before they are saved, so there is nothing to undo
// when one is refused or cancelled. Which rows are expanded is not kept here: it is
// passed in, as `ExpandedRows`.
//
// An answer may leave out the row that the cursor is on: the user sets an order to
// "Shipped" in a list of the open ones, and types on in its next cell. If the row went,
// the cursor would go to another row, and the rest of the text would be saved there. So
// `replaceNodes` puts it back among the own rows, as it last was, and it is an own row
// like any other. `rowKeyListedForCursor` names it until an answer has it again, or the
// cursor leaves it and `removeRowListedForCursor` takes it out.

import {
  hasNodesUnder,
  NodeArrangement,
  NodeTable,
  nodesAbove,
  withoutNodesUnderCollapsed,
  withSameNodesLeftOut,
} from "../node-table";
import {
  canHoldCursor,
  capabilitiesFor,
  createDraftLevelRow,
  createLevelRow,
  depthOf,
  LevelPath,
  namespaceFor,
  PersistentMap,
  RowId,
  rowKindOf,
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
  type SomeRows,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** The rows of a level, with their values. By convention, only the functions here read its fields or make a new one. */
export type ListedRows =
  | {
      /** Null until the first answer. */
      readonly loaded: null;
      readonly listing: RowListing<null>;
      readonly sequence: RowSequence;
      /** May name rows that are not loaded. */
      readonly pending: Pick<PendingWrites, "cells" | "removes">;
    }
  | {
      /** The same object as `listing.nodes` while no row is hidden. */
      readonly loaded: NodeTable | NodeArrangement;
      readonly listing: RowListing<NodeTable | NodeArrangement>;
      readonly sequence: RowSequence;
      /** May name rows that are not loaded. */
      readonly pending: Pick<PendingWrites, "cells" | "removes">;
      /** The own row that the last answer left out, listed only because the cursor is on it or in a level under it. Null when there is none. */
      readonly rowKeyListedForCursor: RowKey | null;
      /** Each is the same object until its own row or its edits change, so that the row is not drawn again. */
      readonly nodesWithPending: PersistentMap<RowKey, RowNode>;
    };

/**
 * Which rows are listed, and in what order. The same object until a row comes, goes,
 * moves, is hidden or listed again, or gets another kind, variant or depth. By
 * convention, only the functions here read its fields.
 */
export type RowSequence = {
  /** From when the sequence last changed, so the values in it may be old. */
  readonly listing: RowListing<null> | RowListing<NodeTable | NodeArrangement>;
};

export type RowReference = {
  readonly id: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

/** Whether a row that has rows under it is expanded. "every" when all are, so that no row need be asked. */
export type ExpandedRows = "every" | ((rowId: RowId) => boolean);

/** The next rows, and how they differ from the ones before. When nothing differs, `change` is null and `rows` is the same object. */
export type ListedRowsTransition = { readonly rows: ListedRows; readonly change: RowsChange | null };

export type ReplaceNodesResult =
  | ({ readonly ok: true } & ListedRowsTransition)
  /** The grid cannot list what came. */
  | { readonly ok: false; readonly error: Error };

// ============================================================================
// Constructors
// ============================================================================

/**
 * The level at `path`, before its first answer. `pending` are its unsaved writes, which
 * it may have from when it was open before. `entryRowKey` is a key that `createDraftKey`
 * made, or null for a level with no entry row.
 */
export function create(
  path: LevelPath,
  pending: PendingWrites = NO_PENDING,
  entryRowKey: RowKey | null = null,
): ListedRows {
  const draftRows = entryRowKey === null ? pending.drafts : [...pending.drafts, createEntryRow(entryRowKey)];
  const listing: UnloadedRowListing = { path, nodes: null, draftRows };
  return {
    loaded: null,
    listing,
    sequence: { listing },
    pending: { cells: pending.cells, removes: pending.removes },
  };
}

// ============================================================================
// Reads
// ============================================================================

/** What to keep and compare, to know whether the list must be drawn again. Read it with `referencesBetween` and `count`. */
export function sequence(rows: ListedRows): RowSequence {
  return rows.sequence;
}

/** Whether the level has had an answer, even one with no rows. */
export function isLoaded(rows: ListedRows): boolean {
  return rows.loaded !== null;
}

/** How many rows are listed. */
export function count({ listing }: ListedRows | RowSequence): number {
  return listing.nodes === null ? 0 : NodeTable.count(listing.nodes) + listing.draftRows.length;
}

/** The key of the entry row, or null when there is none now. */
export function entryRowKey(rows: ListedRows): RowKey | null {
  return entryRowOf(rows.listing)?.rowKey ?? null;
}

/** The unsaved edit of a cell of an own row, if it has one, and whether it is being saved or why that failed. */
export function pendingCellAt(rows: ListedRows, rowId: RowId, colId: ColId): PendingCell | undefined {
  return rows.pending.cells.get(RowId.rowKey(rowId))?.get(colId);
}

/** The unsaved remove of an own row, or the unsaved insert of a new row once it is submitted, and whether it is being saved or why that failed. */
export function pendingRowAt(rows: ListedRows, rowId: RowId): PendingRow | undefined {
  const rowKey = RowId.rowKey(rowId);
  const draftRow = draftRowWithKey(rows.listing, rowKey);
  if (!draftRow) return rows.pending.removes.get(rowKey);
  const { writeId, state } = draftRow;
  return writeId === null || state.status === "editing" ? undefined : { writeId, state };
}

/** Whether the insert or the remove of the row is being saved. Until that is answered the row takes no edit, save or remove. */
export function isRowBeingSaved(rows: ListedRows, rowId: RowId): boolean {
  return pendingRowAt(rows, rowId)?.state.status === "saving";
}

/** Where the row is listed, from 0, or -1 when it is not. */
export function positionOf({ listing }: ListedRows, rowId: RowId): number {
  if (listing.nodes === null) return -1;
  const position = positionOfKey(listing, RowId.rowKey(rowId));
  if (position < 0) return -1;
  // The key may be that of a row of another kind, or on another level.
  return referenceAt(listing, position)?.id === rowId ? position : -1;
}

/** The row with `rowId`, listed or hidden, with its unsaved edits. */
export function byId(rows: ListedRows, rowId: RowId): LevelRow | undefined {
  const row = byKey(rows, RowId.rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return row?.id === rowId ? row : undefined;
}

/** The row with `rowKey`, listed or hidden, with its unsaved edits. A key is unique in its level, whatever the row's kind. */
export function byKey(rows: ListedRows, rowKey: RowKey): LevelRow | undefined {
  if (rows.loaded === null) return undefined;
  const node = NodeTable.byKey(rows.loaded, rowKey);
  if (node) return ownRowOf(rows, node);
  const draftRow = draftRowWithKey(rows.listing, rowKey);
  return draftRow && draftLevelRowOf(rows.listing.path, draftRow);
}

/** The row that the last answer left out, and that is listed until the cursor leaves it, or null when there is none. */
export function rowKeyListedForCursor(rows: ListedRows): RowKey | null {
  return rows.loaded === null ? null : rows.rowKeyListedForCursor;
}

/** Whether a collapsed row hides any row of the level. */
export function hasHiddenRows(rows: ListedRows): boolean {
  return rows.loaded !== null && rows.loaded !== rows.listing.nodes;
}

/** Whether the row is in the level, under a collapsed row. */
export function isHidden(rows: ListedRows, rowId: RowId): boolean {
  if (!hasHiddenRows(rows)) return false;
  return positionOf(rows, rowId) < 0 && byId(rows, rowId) !== undefined;
}

/** The collapsed row that hides `rowId`, or undefined when it is not hidden. */
export function rowIdHiding(rows: ListedRows, rowId: RowId): RowId | undefined {
  if (!isHidden(rows, rowId)) return undefined;
  // The rows between a hidden row and the one that hides it are hidden too.
  return rowIdsAbove(rows, rowId).find((above) => positionOf(rows, above) >= 0);
}

/** The rows that `rowId` is under, nearest first, listed or hidden. Without those of a kind that cannot be collapsed. */
export function rowIdsAbove(rows: ListedRows, rowId: RowId): readonly RowId[] {
  if (rows.loaded === null) return [];
  const position = NodeTable.positionOf(rows.loaded, RowId.rowKey(rowId));
  if (position < 0) return [];
  return nodesAbove(rows.loaded, position)
    .filter(canBeExpanded)
    .map((node) => rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey));
}

/** Whether the row, listed or hidden, can be expanded and collapsed: it has rows under it, and is not of a kind that never hides any, such as a summary. */
export function canExpandRow(rows: ListedRows, rowId: RowId): boolean {
  if (rows.loaded === null) return false;
  const position = NodeTable.positionOf(rows.loaded, RowId.rowKey(rowId));
  const node = NodeTable.at(rows.loaded, position);
  return node !== undefined && canBeExpanded(node) && hasNodesUnder(rows.loaded, position);
}

/** `rows` as they would be listed with every row expanded, for reading its loaded rows by position. */
export function withEveryRowListed(rows: ListedRows): ListedRows {
  if (rows.loaded === null || rows.loaded === rows.listing.nodes) return rows;
  return { ...rows, listing: { ...rows.listing, nodes: rows.loaded } };
}

/** The rows from position `from` up to `to`, with their unsaved edits. */
export function between(rows: ListedRows, from: number, to: number): readonly LevelRow[] {
  if (rows.loaded === null) return [];
  return readRange(rows, from, to, (position) => rowAt(rows, position)!);
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function referencesBetween(rowSequence: RowSequence, from: number, to: number): readonly RowReference[] {
  const { listing } = rowSequence;
  if (listing.nodes === null) return [];
  return readRange(rowSequence, from, to, (position) => referenceAt(listing, position)!);
}

/** The first row, from `position` on in `direction`, that can hold a cursor on a cell or on the whole row, as `at` says. */
export function nearestCursorRowId(
  rows: ListedRows,
  position: number,
  direction: "down" | "up",
  at: "row" | "cell",
): RowId | undefined {
  const { listing } = rows;
  if (listing.nodes === null) return undefined;
  const towards = direction === "down" ? 1 : -1;
  for (let next = position; ; next += towards) {
    const reference = referenceAt(listing, next);
    if (reference === undefined) return undefined;
    if (canHoldCursor(reference.kind, at)) return reference.id;
  }
}

/** Those of `candidates` that are listed, in the order they are listed. Every listed row for "all". */
export function idsAmong(rows: ListedRows, candidates: SomeRows<RowId>): readonly RowId[] {
  const { listing } = rows;
  if (listing.nodes === null) return [];
  if (candidates === "all") return readRange(rows, 0, count(rows), (position) => referenceAt(listing, position)!.id);
  const listed: { readonly rowId: RowId; readonly position: number }[] = [];
  for (const rowId of candidates) {
    const position = positionOf(rows, rowId);
    if (position >= 0) listed.push({ rowId, position });
  }
  listed.sort((a, b) => a.position - b.position);
  return listed.map(({ rowId }) => rowId);
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Takes an answer of the data source as the level's own rows: a list, a `NodeTable`
 * or a `NodeArrangement`. `savedMeanwhile` are the saves confirmed since it was asked
 * for, oldest first. They are put on the answer, which may have been read before
 * them. Unsaved edits and new rows stay.
 *
 * `rowKeyCursorStaysOn` is the row the cursor is on, or the one above the level it is
 * in. It stays listed even if the answer leaves it out. Null when no row has to stay.
 *
 * A row counts as changed when its node is another object. The change is:
 * - `sequence` when rows came, went or moved, or one has another kind, variant or
 *   depth, even a hidden one.
 * - `values` when only values did, with the ids of the changed rows, or "all" when
 *   they are many.
 * - null when nothing changed.
 *
 * A first answer with no rows is a change too: `sequence` if there are new rows, which
 * are listed from then on, or else `values` with no ids.
 */
export function replaceNodes(
  rows: ListedRows,
  incomingNodes: unknown,
  savedMeanwhile: readonly Saved[],
  expandedRows: ExpandedRows,
  rowKeyCursorStaysOn: RowKey | null,
): ReplaceNodesResult {
  const parsed = parseIncomingNodes(incomingNodes, rows.loaded, rows.listing.path);
  if (!parsed.ok) return parsed;

  const answered = savedMeanwhile.reduce(withSaved, parsed.nodes);
  if (rows.loaded === null) return { ok: true, ...loadFirstAnswer(rows, answered, expandedRows) };

  const loaded =
    rowKeyCursorStaysOn === null ? answered : withRowCursorStaysOn(answered, rows.loaded, rowKeyCursorStaysOn);
  const listedForCursor = loaded === answered ? null : rowKeyCursorStaysOn;
  const replaced = replaceOwnRows(rows, loaded, expandedRows);
  return { ok: true, ...setRowKeyListedForCursor(replaced.rows, replaced.change, listedForCursor) };
}

/** Lists the rows again after one was expanded or collapsed. May go once through all the level's rows. */
export function relist(rows: ListedRows, expandedRows: ExpandedRows): ListedRowsTransition {
  if (rows.loaded === null) return { rows, change: null };
  const { loaded, listing } = rows;
  const nodes = listedNodesOf(listing.path, loaded, expandedRows);
  // Expanding a row that is itself hidden lists none.
  if (NodeTable.change(listing.nodes, nodes) === null) return { rows, change: null };
  const next: LoadedRowListing = { ...listing, nodes };
  return { rows: { ...rows, listing: next, sequence: { listing: next } }, change: { kind: "sequence" } };
}

/**
 * Puts a save that the data source confirmed into the own rows, until the next answer
 * brings it.
 * - Edited values: the row stays where it is, even if the data source sorts or
 *   filters by them.
 * - A new row goes last, or where the data source's sort puts it, at depth 0. At its
 *   own depth it would seem to be in the last group, and be hidden with it. If a fetch
 *   has brought the row already, it takes the place and depth it has there.
 *   `replacePending` is what takes it out of the new rows.
 * - A removed row goes alone. Rows that were under it are then under the row above, if
 *   they are deeper than that one.
 *
 * No save changes anything before the first answer, nor does an edit or a remove of a
 * row that is not loaded: the fetch that brings the row brings the save. Saves of
 * chrome rows are passed over, since none are kept here.
 */
export function putSaved(rows: ListedRows, saved: Saved, expandedRows: ExpandedRows): ListedRowsTransition {
  if (rows.loaded === null) return { rows, change: null };
  const replaced = replaceOwnRows(rows, withSaved(rows.loaded, saved), expandedRows);
  const isRowListedForCursor = saved.kind === "remove" && saved.rowKey === rows.rowKeyListedForCursor;
  return isRowListedForCursor ? setRowKeyListedForCursor(replaced.rows, replaced.change, null) : replaced;
}

/** Takes out the row that is listed only for the cursor, once the cursor has left it: the level then lists what the last answer has. */
export function removeRowListedForCursor(rows: ListedRows, expandedRows: ExpandedRows): ListedRowsTransition {
  if (rows.loaded === null || rows.rowKeyListedForCursor === null) return { rows, change: null };
  return putSaved(rows, { kind: "remove", path: rows.listing.path, rowKey: rows.rowKeyListedForCursor }, expandedRows);
}

/**
 * Takes `pending` in place of the unsaved writes the level had. `changedRowKeys` must
 * have every row whose writes differ: no other row is looked at.
 *
 * The change is `sequence` when a listed new row came or went. Otherwise it is
 * `values`, with those of `changedRowKeys` that have another value, or another state
 * of a save.
 *
 * What is typed in the entry row makes a new row with the same key. The level has no
 * entry row then, until `setEntryRowKey`.
 */
export function replacePending(
  rows: ListedRows,
  pending: PendingWrites,
  changedRowKeys: ReadonlySet<RowKey>,
): ListedRowsTransition {
  const { cells, removes, drafts } = pending;
  const entryRow = entryRowOf(rows.listing);
  const isEntryRowKept = entryRow !== undefined && !drafts.some(({ rowKey }) => rowKey === entryRow.rowKey);
  const incomingDraftRows = isEntryRowKept ? [...drafts, entryRow] : drafts;
  const nextPending = { cells, removes };

  if (rows.loaded === null) {
    const draftRows = keepUnchangedDraftRows(rows.listing.draftRows, incomingDraftRows);
    return {
      rows: { ...rows, listing: { ...rows.listing, draftRows }, pending: nextPending },
      change: { kind: "values", rowIds: [] },
    };
  }

  const { rows: withDraftRows, hasSequenceChanged } = replaceLoadedDraftRows(rows, incomingDraftRows);
  const next = withNodesWithPending(rows, { ...withDraftRows, pending: nextPending }, changedRowKeys);
  if (hasSequenceChanged) return { rows: next, change: { kind: "sequence" } };

  const rowIds: RowId[] = [];
  for (const rowKey of changedRowKeys) {
    const row = byKey(next, rowKey);
    if (row && hasRowPendingChanged(rows, next, rowKey)) rowIds.push(row.id);
  }
  return { rows: next, change: { kind: "values", rowIds } };
}

/** Gives the level an entry row with `rowKey`, which `createDraftKey` made, once the last one became a new row. */
export function setEntryRowKey(rows: ListedRows, rowKey: RowKey): ListedRowsTransition {
  if (entryRowKey(rows) === rowKey) return { rows, change: null };
  const withoutEntry = rows.listing.draftRows.filter(({ writeId }) => writeId !== null);
  const nextDraftRows = [...withoutEntry, createEntryRow(rowKey)];
  if (rows.loaded === null) {
    const draftRows = keepUnchangedDraftRows(rows.listing.draftRows, nextDraftRows);
    return { rows: { ...rows, listing: { ...rows.listing, draftRows } }, change: { kind: "values", rowIds: [] } };
  }
  const { rows: next, hasSequenceChanged } = replaceLoadedDraftRows(rows, nextDraftRows);
  return { rows: next, change: hasSequenceChanged ? { kind: "sequence" } : { kind: "values", rowIds: [] } };
}

// ============================================================================
// Internal
// ============================================================================

type RowListing<Nodes extends NodeTable | NodeArrangement | null = NodeTable | NodeArrangement | null> = {
  readonly path: LevelPath;
  /** Null until the first answer. */
  readonly nodes: Nodes;
  /** In the order they were made. The entry row is the one whose `writeId` is null. */
  readonly draftRows: readonly DraftRow[];
};

type UnloadedRowListing = RowListing<null>;
type LoadedRowListing = RowListing<NodeTable | NodeArrangement>;
type UnloadedListedRows = Extract<ListedRows, { readonly loaded: null }>;
type LoadedListedRows = Extract<ListedRows, { readonly loaded: NodeTable | NodeArrangement }>;
type LoadedRowsTransition = { readonly rows: LoadedListedRows; readonly change: RowsChange | null };

type PendingRowCells = ReadonlyMap<ColId, PendingCell>;

const NO_PENDING_CELLS: PendingRowCells = new Map();
const NO_PENDING: PendingWrites = { cells: new Map(), removes: new Map(), drafts: [] };

function parseIncomingNodes(
  incomingNodes: unknown,
  loadedBefore: NodeTable | NodeArrangement | null,
  path: LevelPath,
): { readonly ok: true; readonly nodes: NodeTable | NodeArrangement } | { readonly ok: false; readonly error: Error } {
  if (NodeTable.is(incomingNodes) || NodeArrangement.is(incomingNodes)) {
    return { ok: true, nodes: incomingNodes };
  }
  // Share `NO_NODES` on an empty first answer instead of allocating a fresh empty table.
  let previous: NodeTable | undefined;
  if (loadedBefore === null) previous = NodeTable.NO_NODES;
  else if (NodeTable.is(loadedBefore)) previous = loadedBefore;
  const made = NodeTable.create(incomingNodes, { previous, label: formatPath(path) });
  return made.ok ? { ok: true, nodes: made.table } : { ok: false, error: new Error(made.problem) };
}

/** Transitions an unloaded level on its first answer. New rows become listed from then on. */
function loadFirstAnswer(
  rows: UnloadedListedRows,
  loaded: NodeTable | NodeArrangement,
  expandedRows: ExpandedRows,
): ListedRowsTransition {
  const { path, draftRows } = rows.listing;
  const listedNodes = listedNodesOf(path, loaded, expandedRows);
  const listing: LoadedRowListing = { path, nodes: listedNodes, draftRows };
  const hasListedRows = NodeTable.count(loaded) > 0 || draftRows.length > 0;
  const next: LoadedListedRows = {
    loaded,
    listing,
    sequence: hasListedRows ? { listing } : rows.sequence,
    pending: rows.pending,
    rowKeyListedForCursor: null,
    nodesWithPending: nodesWithPendingFor(loaded, rows.pending.cells),
  };
  return { rows: next, change: hasListedRows ? { kind: "sequence" } : { kind: "values", rowIds: [] } };
}

/** `rows` with `loaded` as its own rows, and how they differ from the ones it had. */
function replaceOwnRows(
  rows: LoadedListedRows,
  loaded: NodeTable | NodeArrangement,
  expandedRows: ExpandedRows,
): LoadedRowsTransition {
  const { path, draftRows } = rows.listing;
  const change = NodeTable.change(rows.loaded, loaded);
  if (change === null) return { rows, change: null };

  if (change.kind === "sequence") {
    const listing: LoadedRowListing = { path, nodes: listedNodesOf(path, loaded, expandedRows), draftRows };
    const next: LoadedListedRows = { ...rows, loaded, listing, sequence: { listing } };
    return { rows: withNodesWithPending(rows, next, rows.pending.cells.keys()), change: { kind: "sequence" } };
  }

  // Only values changed, so the same rows stay hidden. `withSameNodesLeftOut` leaves them out
  // without going through every row, but it cannot when the data source made its table anew.
  const nodes =
    withSameNodesLeftOut(loaded, rows.loaded, rows.listing.nodes) ?? listedNodesOf(path, loaded, expandedRows);
  const next: LoadedListedRows = { ...rows, loaded, listing: { path, nodes, draftRows } };
  if (change.positions === "all") {
    // Too many rows to name. Only those with unsaved edits have a node to make again.
    return {
      rows: withNodesWithPending(rows, next, rows.pending.cells.keys()),
      change: { kind: "values", rowIds: "all" },
    };
  }

  const rowKeys: RowKey[] = [];
  const rowIds: RowId[] = [];
  for (const position of change.positions) {
    const node = NodeTable.at(loaded, position)!;
    rowKeys.push(node.rowKey);
    rowIds.push(rowIdOf(path, rowKindOf(node), node.rowKey));
  }
  return { rows: withNodesWithPending(rows, next, rowKeys), change: { kind: "values", rowIds } };
}

/**
 * `answered`, with the row that the cursor stays on put back as it was in `previous` if
 * the answer left it out. Returns `answered` itself when nothing was put back.
 *
 * What it is under is settled first, since its place among the rows says that too: the
 * nearest of the rows above it that came again, or none, and then it is at the top. There
 * it goes before the first of the rows that followed it under the same row, or last. So
 * it never seems to belong to another group, though the groups came in another order or
 * its own went, and it takes no row from another. A row comes under it only if it stands
 * first under the same row and two further in than that.
 *
 * `f` was left out, and its group came last:
 *
 *   previous   Open: e f   Paid: g
 *   answered   Paid: g   Open: e
 *   returned   Paid: g   Open: e f
 */
function withRowCursorStaysOn(
  answered: NodeTable | NodeArrangement,
  previous: NodeTable | NodeArrangement,
  rowKeyCursorStaysOn: RowKey,
): NodeTable | NodeArrangement {
  const positionBefore = NodeTable.positionOf(previous, rowKeyCursorStaysOn);
  const node = NodeTable.at(previous, positionBefore);
  if (node === undefined || NodeTable.byKey(answered, rowKeyCursorStaysOn)) return answered;

  const above = nodesAbove(previous, positionBefore).find((each) => NodeTable.byKey(answered, each.rowKey));
  const aboveInAnswered = above && NodeTable.byKey(answered, above.rowKey);
  // The rows under `above` in `answered` are those from `from` up to `to`.
  let depth = 0;
  let from = 0;
  let to = NodeTable.count(answered);
  if (aboveInAnswered !== undefined) {
    depth = depthOf(aboveInAnswered) + 1;
    from = NodeTable.positionOf(answered, aboveInAnswered.rowKey) + 1;
    to = from;
    let under = NodeTable.at(answered, to);
    while (under !== undefined && depthOf(under) >= depth) under = NodeTable.at(answered, ++to);
  }

  let insertBeforePosition = to;
  for (let next = positionBefore + 1; ; next++) {
    const below = NodeTable.at(previous, next);
    if (below === undefined || (above !== undefined && depthOf(below) <= depthOf(above))) break;
    const position = NodeTable.positionOf(answered, below.rowKey);
    const belowInAnswered = NodeTable.at(answered, position);
    if (belowInAnswered === undefined || position < from || position >= to) continue;
    // Before a deeper row, it would take that row from the one it is under. Right after `above`, that is `above` itself.
    if (position !== from && depthOf(belowInAnswered) !== depth) continue;
    insertBeforePosition = position;
    break;
  }
  return NodeTable.withNodeBefore(answered, insertBeforePosition, withDepth(node, depth));
}

/** `rows` with `rowKey` as its `rowKeyListedForCursor`. The change names the row that was it and the one that is, since both look different. */
function setRowKeyListedForCursor(
  rows: LoadedListedRows,
  change: RowsChange | null,
  rowKey: RowKey | null,
): ListedRowsTransition {
  if (rows.rowKeyListedForCursor === rowKey) return { rows, change };
  const next: LoadedListedRows = { ...rows, rowKeyListedForCursor: rowKey };
  if (change?.kind === "sequence" || change?.rowIds === "all") return { rows: next, change };
  const rowIds = new Set(change?.rowIds);
  for (const each of [rows.rowKeyListedForCursor, rowKey]) {
    if (each === null) continue;
    const row = byKey(next, each);
    if (row) rowIds.add(row.id);
  }
  return { rows: next, change: { kind: "values", rowIds: [...rowIds] } };
}

/** Keeps the previous object of each new row whose write, values and state did not change. */
function keepUnchangedDraftRows(before: readonly DraftRow[], incoming: readonly DraftRow[]): readonly DraftRow[] {
  const beforeByKey = new Map(before.map((row) => [row.rowKey, row]));
  return incoming.map((row) => {
    const rowBefore = beforeByKey.get(row.rowKey);
    return rowBefore && draftRowEquals(rowBefore, row) ? rowBefore : row;
  });
}

/** `rows` with `incomingDraftRows`, keeping unchanged objects and updating `sequence` when listed keys changed. */
function replaceLoadedDraftRows(
  rows: LoadedListedRows,
  incomingDraftRows: readonly DraftRow[],
): { readonly rows: LoadedListedRows; readonly hasSequenceChanged: boolean } {
  const { listing } = rows;
  const kept = keepUnchangedDraftRows(listing.draftRows, incomingDraftRows);
  const next: LoadedRowListing = { ...listing, draftRows: kept };
  const isInPlace =
    kept.length === listing.draftRows.length &&
    kept.every(({ rowKey }, index) => rowKey === listing.draftRows[index].rowKey);
  if (isInPlace) return { rows: { ...rows, listing: next }, hasSequenceChanged: false };
  return { rows: { ...rows, listing: next, sequence: { listing: next } }, hasSequenceChanged: true };
}

function createEntryRow(rowKey: RowKey): DraftRow {
  return { rowKey, writeId: null, values: {}, state: { status: "editing" } };
}

function entryRowOf({ draftRows }: RowListing): DraftRow | undefined {
  const last = draftRows.at(-1);
  return last?.writeId === null ? last : undefined;
}

/** Data sync makes a new `DraftRow` each time, but keeps its `values` and `state` until they change. */
function draftRowEquals(before: DraftRow, after: DraftRow): boolean {
  return before.writeId === after.writeId && before.values === after.values && before.state === after.state;
}

function hasRowPendingChanged(before: LoadedListedRows, after: LoadedListedRows, rowKey: RowKey): boolean {
  return (
    !hasSameCells(before.pending.cells.get(rowKey), after.pending.cells.get(rowKey)) ||
    !hasSameWrite(before.pending.removes.get(rowKey), after.pending.removes.get(rowKey)) ||
    draftRowWithKey(before.listing, rowKey) !== draftRowWithKey(after.listing, rowKey)
  );
}

/** Overlaid own rows for a level's first answer, from any pending cell edits it already had. */
function nodesWithPendingFor(
  loaded: NodeTable | NodeArrangement,
  cellsByRow: PendingWrites["cells"],
): PersistentMap<RowKey, RowNode> {
  let overlaid = PersistentMap.empty<RowKey, RowNode>();
  for (const [rowKey, cells] of cellsByRow) {
    const node = NodeTable.byKey(loaded, rowKey);
    if (node) overlaid = overlaid.set(rowKey, withCells(node, cells));
  }
  return overlaid;
}

/**
 * `after` with `nodesWithPending` brought up to date for `rowKeys`, the rows whose
 * node or edits may differ from `before`. Only these are looked at. When `writeCells`
 * writes many rows, each row gets its own answer. If every answer went through all of
 * those rows, the cost would grow with the square of their number.
 */
function withNodesWithPending(
  before: LoadedListedRows,
  after: LoadedListedRows,
  rowKeys: Iterable<RowKey>,
): LoadedListedRows {
  let { nodesWithPending } = before;
  for (const rowKey of rowKeys) {
    const node = NodeTable.byKey(after.loaded, rowKey);
    const cells = after.pending.cells.get(rowKey);
    if (!node || !cells) {
      nodesWithPending = nodesWithPending.delete(rowKey);
      continue;
    }
    const isAsBefore =
      node === NodeTable.byKey(before.loaded, rowKey) && hasSameValues(before.pending.cells.get(rowKey), cells);
    if (isAsBefore) continue;
    nodesWithPending = nodesWithPending.set(rowKey, withCells(node, cells));
  }
  return { ...after, nodesWithPending };
}

/** `node` with the values of `cells` in it. */
function withCells(node: RowNode, cells: PendingRowCells): RowNode {
  const values = { ...node.values };
  for (const [colId, { value }] of cells) values[colId] = value;
  return { ...node, values };
}

/** Whether a row has the same edits, each in the same state of its save. */
function hasSameCells(before: PendingRowCells = NO_PENDING_CELLS, after: PendingRowCells = NO_PENDING_CELLS): boolean {
  if (before === after) return true;
  if (before.size !== after.size) return false;
  for (const [colId, cellAfter] of after) {
    const cellBefore = before.get(colId);
    if (!cellBefore || !Object.is(cellBefore.value, cellAfter.value) || !hasSameWrite(cellBefore, cellAfter)) {
      return false;
    }
  }
  return true;
}

/** Whether it is the same write, in the same state of its save, or none both times. */
function hasSameWrite(
  before: PendingCell | PendingRow | undefined,
  after: PendingCell | PendingRow | undefined,
): boolean {
  return before?.writeId === after?.writeId && before?.state === after?.state;
}

function hasSameValues(before: PendingRowCells = NO_PENDING_CELLS, after: PendingRowCells = NO_PENDING_CELLS): boolean {
  if (before === after) return true;
  if (before.size !== after.size) return false;
  for (const [colId, cellAfter] of after) {
    const cellBefore = before.get(colId);
    if (!cellBefore || !Object.is(cellBefore.value, cellAfter.value)) return false;
  }
  return true;
}

/** `nodes` with `saved` in them, and no row moved. The same object when that changes nothing. */
function withSaved(nodes: NodeTable | NodeArrangement, saved: Saved): NodeTable | NodeArrangement {
  const table = NodeTable.is(nodes) ? nodes : NodeArrangement.tableOf(nodes);
  const update = updateOfSaved(table, saved);
  if (update === null) return nodes;
  const updated = NodeTable.update(table, [update]);
  if (!updated.ok) throw new Error(updated.problem);
  return NodeTable.is(nodes) ? updated.table : NodeArrangement.withTableHoldingPlace(nodes, updated.table);
}

/** The update that puts `saved` in `table`, or null when that changes nothing. */
function updateOfSaved(table: NodeTable, saved: Saved): NodeUpdate | null {
  switch (saved.kind) {
    case "values": {
      const node = NodeTable.byKey(table, saved.rowKey);
      if (!node || hasAllValues(node, saved.values)) return null;
      return { kind: "replace", node: { ...node, values: { ...node.values, ...saved.values } } };
    }
    case "insert": {
      const existing = NodeTable.byKey(table, saved.node.rowKey);
      if (existing) return { kind: "replace", node: withDepth(saved.node, depthOf(existing)) };
      return { kind: "insert", node: withDepth(saved.node, 0) };
    }
    case "remove":
      return NodeTable.byKey(table, saved.rowKey) ? { kind: "remove", rowKey: saved.rowKey } : null;
    case "chromeRows":
      return null;
  }
}

function hasAllValues(node: RowNode, values: Readonly<Record<ColId, unknown>>): boolean {
  for (const colId of Object.keys(values)) {
    if (!Object.is(node.values[colId], values[colId])) return false;
  }
  return true;
}

/** `node` with `depth`, or `node` itself when it has it. */
function withDepth(node: RowNode, depth: number): RowNode {
  return depthOf(node) === depth ? node : { ...node, depth };
}

/** `loaded` without the rows under a collapsed row. The same object when that leaves none out. */
function listedNodesOf(
  path: LevelPath,
  loaded: NodeTable | NodeArrangement,
  expandedRows: ExpandedRows,
): NodeTable | NodeArrangement {
  if (expandedRows === "every") return loaded;
  return withoutNodesUnderCollapsed(
    loaded,
    (node) => !canBeExpanded(node) || expandedRows(rowIdOf(path, rowKindOf(node), node.rowKey)),
  );
}

/** Whether a row of the kind of `node` can hide the rows under it. A summary cannot. */
function canBeExpanded(node: RowNode): boolean {
  return capabilitiesFor(rowKindOf(node)).expansion !== "none";
}

/** The new row or entry row listed at `position`, if one is. */
function draftRowAt({ nodes, draftRows }: LoadedRowListing, position: number): DraftRow | undefined {
  return draftRows[position - NodeTable.count(nodes)];
}

function positionOfKey({ nodes, draftRows }: LoadedRowListing, rowKey: RowKey): number {
  const position = NodeTable.positionOf(nodes, rowKey);
  if (position >= 0) return position;
  const index = draftRows.findIndex((each) => each.rowKey === rowKey);
  return index >= 0 ? NodeTable.count(nodes) + index : -1;
}

function referenceAt(listing: LoadedRowListing, position: number): RowReference | undefined {
  const node = NodeTable.at(listing.nodes, position);
  const row = node ?? draftRowAt(listing, position);
  if (!row) return undefined;
  const kind = node ? rowKindOf(node) : "draft";
  return { id: rowIdOf(listing.path, kind, row.rowKey), kind, variant: row.variant };
}

function rowAt(rows: LoadedListedRows, position: number): LevelRow | undefined {
  const { listing } = rows;
  const node = NodeTable.at(listing.nodes, position);
  if (node) return ownRowOf(rows, node);
  const draftRow = draftRowAt(listing, position);
  return draftRow && draftLevelRowOf(listing.path, draftRow);
}

/** The row of `node`, an own row, with its unsaved edits. */
function ownRowOf(rows: LoadedListedRows, node: RowNode): LevelRow {
  const rowId = rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey);
  return createLevelRow(rowId, rows.nodesWithPending.get(node.rowKey) ?? node);
}

function draftLevelRowOf(path: LevelPath, draftRow: DraftRow): LevelRow {
  return createDraftLevelRow(rowIdOf(path, "draft", draftRow.rowKey), draftRow);
}

function draftRowWithKey({ draftRows }: RowListing, rowKey: RowKey): DraftRow | undefined {
  return draftRows.find((each) => each.rowKey === rowKey);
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
