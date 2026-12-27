// The rows of one open level. Its own rows are those the data source gave.
//
//   loaded            every own row, with the saves confirmed since it came
//   listing.nodes     the own rows, less those under a collapsed row
//   listing.newRows   rows that are not saved yet, then the entry row: the blank
//                     row that a new row is typed into
//   pending           edits and removes of own rows that are not saved. A row whose
//                     remove is not saved stays listed
//   nodesWithPending  the own rows that have such edits, with the edits in them
//   sequence          changes only when rows come, go or move, so that an edit of
//                     a value does not draw the list again
//
// The level lists `listing.nodes` and then `listing.newRows`, and positions count
// through both. Before the first answer it lists nothing, not even new rows: they
// would look like all that the level has.
//
// `byId` and `byKey` find hidden rows too. `count`, `positionOf`, `between` and
// the others that deal in positions know only the listed ones.
//
// Edits are never put in `loaded` before they are saved, so there is nothing to undo
// when one is refused or cancelled. Which rows are expanded is not kept here: it is
// passed in, as `IsExpanded`.
//
// An answer may leave out the row that the cursor is on: the user sets an order to
// "Shipped" in a list of the open ones, and types on in its next cell. If the row went,
// the cursor would go to another row, and the rest of the text would be saved there. So
// `replaceNodes` puts it back among the own rows, as it last was, and it is an own row
// like any other. `rowKeyListedForCursor` names it until an answer has it again, or the
// cursor leaves it and `removeRowListedForCursor` takes it out.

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
export type ListedRows = {
  /** Null until the first answer. The same object as `listing.nodes` while no row is hidden. */
  readonly loaded: NodeTable | NodeArrangement | null;
  readonly listing: RowListing;
  readonly sequence: RowSequence;
  /** May name rows that are not loaded. */
  readonly pending: Pick<PendingWrites, "cells" | "removes">;
  /** The own row that the last answer left out, listed only because the cursor is on it or in a level under it. Null when there is none. */
  readonly rowKeyListedForCursor: RowKey | null;
  /** Each is the same object until its own row or its edits change, so that the row is not drawn again. */
  readonly nodesWithPending: PMap<RowKey, RowNode>;
};

/**
 * Which rows are listed, and in what order. The same object until a row comes, goes,
 * moves, is hidden or listed again, or gets another kind, variant or depth. By
 * convention, only the functions here read its fields.
 */
export type RowSequence = {
  /** From when the sequence last changed, so the values in it may be old. */
  readonly listing: RowListing;
};

export type RowRef = {
  readonly id: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

/** Whether a row that has rows under it is expanded. "every" when all are, so that no row need be asked. */
export type IsExpanded = "every" | ((rowId: RowId) => boolean);

/** The next rows, and how they differ from the ones before. When nothing differs, `change` is null and `rows` is the same object. */
export type ListedRowsTransition = { readonly rows: ListedRows; readonly change: RowsChange | null };

export type ReplaceNodesResult =
  | ({ readonly ok: true } & ListedRowsTransition)
  /** The grid cannot show what came. */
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

/** What to keep and compare, to know whether the list must be drawn again. Read it with `refsBetween` and `count`. */
export function sequence(rows: ListedRows): RowSequence {
  return rows.sequence;
}

/** Whether the level has had an answer, even one with no rows. */
export function isLoaded(rows: ListedRows): boolean {
  return rows.loaded !== null;
}

/** How many rows are listed. */
export function count({ listing }: ListedRows | RowSequence): number {
  return listing.nodes === null ? 0 : NodeTable.count(listing.nodes) + listing.newRows.length;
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
  const newRow = newRowWithKey(rows.listing, rowKey);
  if (!newRow) return rows.pending.removes.get(rowKey);
  const { writeId, state } = newRow;
  return writeId === null || state.status === "editing" ? undefined : { writeId, state };
}

/** Whether the insert or the remove of the row is being saved. Until that is answered the row takes no edit, save or remove. */
export function isRowBeingSaved(rows: ListedRows, rowId: RowId): boolean {
  return pendingRowAt(rows, rowId)?.state.status === "saving";
}

/** Where the row is listed, from 0, or -1 when it is not. */
export function positionOf({ listing }: ListedRows, rowId: RowId): number {
  const position = positionOfKey(listing, RowId.rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return refAt(listing, position)?.id === rowId ? position : -1;
}

/** The row with `rowId`, listed or hidden, with its unsaved edits. */
export function byId(rows: ListedRows, rowId: RowId): LevelRow | undefined {
  const row = byKey(rows, RowId.rowKey(rowId));
  // The key may be that of a row of another kind, or on another level.
  return row?.id === rowId ? row : undefined;
}

/** The row with `rowKey`, listed or hidden, with its unsaved edits. A key is unique in its level, whatever the row's kind. */
export function byKey(rows: ListedRows, rowKey: RowKey): LevelRow | undefined {
  const { loaded, listing } = rows;
  if (loaded === null) return undefined;
  const node = nodeWithKey(loaded, rowKey);
  if (node) return ownRowOf(rows, node);
  const newRow = newRowWithKey(listing, rowKey);
  return newRow && newRowOf(listing.path, newRow);
}

/** The row that the last answer left out, and that is listed until the cursor leaves it, or null when there is none. */
export function rowKeyListedForCursor(rows: ListedRows): RowKey | null {
  return rows.rowKeyListedForCursor;
}

/** Whether a collapsed row hides any row of the level. */
export function hasHiddenRows(rows: ListedRows): boolean {
  return rows.loaded !== rows.listing.nodes;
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
  const own = loadedNodesOf(rows);
  const position = NodeTable.positionOf(own, RowId.rowKey(rowId));
  if (position < 0) return [];
  return rowsAbove(own, position)
    .filter(canBeExpanded)
    .map((node) => rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey));
}

/** Whether the row, listed or hidden, can be expanded and collapsed: it has rows under it, and is not of a kind that never hides any, such as a summary. */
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

/** The rows from position `from` up to `to`, with their unsaved edits. */
export function between(rows: ListedRows, from: number, to: number): readonly LevelRow[] {
  return readRange(rows, from, to, (position) => rowAt(rows, position)!);
}

/** What a renderer needs to mount the rows from position `from` up to `to`. */
export function refsBetween(rowSequence: RowSequence, from: number, to: number): readonly RowRef[] {
  return readRange(rowSequence, from, to, (position) => refAt(rowSequence.listing, position)!);
}

/** The first row, from `position` on in `direction`, that can hold a cursor on a cell or on the whole row, as `at` says. */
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

/** Those of `candidates` that are listed, in the order they are listed. Every listed row for "all". */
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

/** Lists the rows again after one was expanded or collapsed. May go once through all the level's rows. */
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
  const isEntryRowKept = entryRow && !drafts.some(({ rowKey }) => rowKey === entryRow.rowKey);
  const { rows: withNewRows, change } = replaceNewRows(rows, isEntryRowKept ? [...drafts, entryRow] : drafts);
  const next = withNodesRemade(rows, { ...withNewRows, pending: { cells, removes } }, changedRowKeys);
  if (change?.kind === "sequence") return { rows: next, change };

  const rowIds: RowId[] = [];
  for (const rowKey of changedRowKeys) {
    const row = byKey(next, rowKey);
    if (!row) continue;
    const isUnchanged =
      hasSameCells(rows.pending.cells.get(rowKey), cells.get(rowKey)) &&
      hasSameWrite(rows.pending.removes.get(rowKey), removes.get(rowKey)) &&
      newRowWithKey(rows.listing, rowKey) === newRowWithKey(next.listing, rowKey);
    if (!isUnchanged) rowIds.push(row.id);
  }
  return { rows: next, change: { kind: "values", rowIds } };
}

/** Gives the level an entry row with `rowKey`, which `createDraftKey` made, once the last one became a new row. */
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
  /** Null until the first answer. */
  readonly nodes: NodeTable | NodeArrangement | null;
  /** In the order they were made. The entry row is the one whose `writeId` is null. */
  readonly newRows: readonly DraftRow[];
};

type RowCells = ReadonlyMap<ColId, PendingCell>;

const NO_CELLS: RowCells = new Map();
const NO_PENDING: PendingWrites = { cells: new Map(), removes: new Map(), drafts: [] };

/** `rows` with `loaded` as its own rows, and how they differ from the ones it had. */
function replaceOwnRows(
  rows: ListedRows,
  loaded: NodeTable | NodeArrangement,
  isExpanded: IsExpanded,
): ListedRowsTransition {
  const { path, newRows } = rows.listing;
  const loadedBefore = loadedNodesOf(rows);
  const change = NodeTable.change(loadedBefore, loaded);

  if (change === null) {
    if (isLoaded(rows)) return { rows, change: null };
    // The first answer, with no rows. The new rows are listed from now on.
    const listing: RowListing = { path, nodes: loaded, newRows };
    if (newRows.length === 0) return { rows: { ...rows, loaded, listing }, change: { kind: "values", rowIds: [] } };
    return { rows: { ...rows, loaded, listing, sequence: { listing } }, change: { kind: "sequence" } };
  }

  if (change.kind === "sequence") {
    const listing: RowListing = { path, nodes: expandedNodesOf(path, loaded, isExpanded), newRows };
    const next = { ...rows, loaded, listing, sequence: { listing } };
    return { rows: withNodesRemade(rows, next, rows.pending.cells.keys()), change: { kind: "sequence" } };
  }

  // Only values changed, so the same rows stay hidden. `withSameRowsLeftOut` leaves them out
  // without going through every row, but it cannot when the data source made its table anew.
  const nodes =
    withSameRowsLeftOut(loaded, loadedBefore, nodesOf(rows.listing)) ?? expandedNodesOf(path, loaded, isExpanded);
  const next = { ...rows, loaded, listing: { path, nodes, newRows } };
  if (change.positions === "all") {
    // Too many rows to name. Only those with unsaved edits have a node to make again.
    return { rows: withNodesRemade(rows, next, rows.pending.cells.keys()), change: { kind: "values", rowIds: "all" } };
  }

  const changed = change.positions.map((position) => NodeTable.at(loaded, position)!);
  const rowKeys = changed.map((node) => node.rowKey);
  const rowIds = changed.map((node) => rowIdOf(path, rowKindOf(node), node.rowKey));
  return { rows: withNodesRemade(rows, next, rowKeys), change: { kind: "values", rowIds } };
}

/**
 * `answered`, with the row that the cursor stays on put back as it was in `previous` if
 * the answer left it out. It goes before the first of the rows below it that came again,
 * or last. It is under the nearest of the rows above it that came again, or at the top:
 * if its heading went too, it must not seem to belong to the group before.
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

/** `replaced` with `rowKey` as its `rowKeyListedForCursor`. The change names the row that was it and the one that is, since both look different. */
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

/**
 * `rows` with `newRows`, where one that did not change stays the same object. The
 * change is `sequence` when a listed one came or went. Otherwise it names no row: the
 * caller finds which have other values.
 */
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

/** Data sync makes a new `DraftRow` each time, but keeps its `values` and `state` until they change. */
function isSameNewRow(before: DraftRow, after: DraftRow): boolean {
  return before.writeId === after.writeId && before.values === after.values && before.state === after.state;
}

/**
 * `after` with `nodesWithPending` brought up to date for `rowKeys`, the rows whose
 * node or edits may differ from `before`. Only these are looked at. When `writeCells`
 * writes many rows, each row gets its own answer. If every answer went through all of
 * those rows, the cost would grow with the square of their number.
 */
function withNodesRemade(before: ListedRows, after: ListedRows, rowKeys: Iterable<RowKey>): ListedRows {
  let { nodesWithPending } = before;
  for (const rowKey of rowKeys) {
    const node = nodeWithKey(loadedNodesOf(after), rowKey);
    const cells = after.pending.cells.get(rowKey);
    if (!node || !cells) {
      nodesWithPending = nodesWithPending.delete(rowKey);
      continue;
    }
    const isAsBefore =
      node === nodeWithKey(loadedNodesOf(before), rowKey) && hasSameValues(before.pending.cells.get(rowKey), cells);
    if (!isAsBefore) nodesWithPending = nodesWithPending.set(rowKey, withCells(node, cells));
  }
  return { ...after, nodesWithPending };
}

/** `node` with the values of `cells` in it. */
function withCells(node: RowNode, cells: RowCells): RowNode {
  const values = { ...node.values };
  for (const [colId, { value }] of cells) values[colId] = value;
  return { ...node, values };
}

/** Whether a row has the same edits, each in the same state of its save. */
function hasSameCells(before: RowCells = NO_CELLS, after: RowCells = NO_CELLS): boolean {
  return hasSameValues(before, after) && [...after].every(([colId, cell]) => hasSameWrite(before.get(colId), cell));
}

/** Whether it is the same write, in the same state of its save, or none both times. */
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

/** `node` with `depth`, or `node` itself when it has it. */
function withDepth(node: RowNode, depth: number): RowNode {
  return depthOf(node) === depth ? node : { ...node, depth };
}

function nodeWithKey(nodes: NodeTable | NodeArrangement, rowKey: RowKey): RowNode | undefined {
  return NodeTable.at(nodes, NodeTable.positionOf(nodes, rowKey));
}

/** `loaded` without the rows under a collapsed row. The same object when that leaves none out. */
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

/** Whether a row of the kind of `node` can hide the rows under it. A summary cannot. */
function canBeExpanded(node: RowNode): boolean {
  return capabilitiesFor(rowKindOf(node)).expansion !== "none";
}

function loadedNodesOf({ loaded }: ListedRows): NodeTable | NodeArrangement {
  return loaded ?? NodeTable.NO_NODES;
}

function nodesOf({ nodes }: RowListing): NodeTable | NodeArrangement {
  return nodes ?? NodeTable.NO_NODES;
}

/** The new row or entry row listed at `position`, if one is. */
function newRowAt({ nodes, newRows }: RowListing, position: number): DraftRow | undefined {
  return nodes === null ? undefined : newRows[position - NodeTable.count(nodes)];
}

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
  if (node) return ownRowOf(rows, node);
  const newRow = newRowAt(listing, position);
  return newRow && newRowOf(listing.path, newRow);
}

/** The row of `node`, an own row, with its unsaved edits. */
function ownRowOf(rows: ListedRows, node: RowNode): LevelRow {
  const rowId = rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey);
  return createLevelRow(rowId, rows.nodesWithPending.get(node.rowKey) ?? node);
}

function newRowOf(path: LevelPath, newRow: DraftRow): LevelRow {
  return createDraftLevelRow(rowIdOf(path, "draft", newRow.rowKey), newRow);
}

function newRowWithKey({ newRows }: RowListing, rowKey: RowKey): DraftRow | undefined {
  return newRows.find((each) => each.rowKey === rowKey);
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
