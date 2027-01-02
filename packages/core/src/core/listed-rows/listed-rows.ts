// Row state for one open level, combining data-source rows, collapsed-row
// visibility, unsaved drafts (plus any entry row), and pending cell or row
// writes.
//
// Each loaded `ListedRows` tracks:
// - `loaded`: all data-source rows for the level with confirmed saves applied.
// - `listing.nodes`: the subset of `loaded` not hidden under a collapsed row.
// - `query` and `page`: what `loaded` was fetched with, which differs from what
//   the level asks for now while a fetch for another query or page is out.
// - `newRows`: unsaved draft rows in creation order, followed by the blank entry
//   row (if the level accepts new rows).
// - `listing.draftRows`: `newRows`, or none of them. New rows stand at the end of
//   the whole list, so a page that is not the last lists none (see `replaceNodes`).
// - `pending` and `nodesWithPending`: unsaved cell edits and row removals
//   overlaid onto `loaded` without mutating `loaded`, so cancelling or refusing
//   a write restores the saved value immediately.
// - `sequence`: a `RowSequence` snapshot that keeps the same reference across
//   value-only updates, so renderers do not rebuild the row list when cell
//   values change.
//
// Listed positions run through `listing.nodes`, with `listing.draftRows` above
// the level's closing rows. The closing rows are the anchored rows (`isAnchored`)
// at depth `0` that end `nodes`, such as a grand total, or none. A saved new row and a
// row put back for the cursor are inserted above them too, so a total stays at
// the bottom of the level:
//
//   opening balance, a, b, | draft, entry row, | tax, grand total
//   own rows               | draftRows         | closing rows
//
// `closingRowsStartOf` finds them from `nodes` on each read, by a walk over the
// closing rows alone. No position is stored for them.
//
// Before the first fetch answer (`loaded === null`), the level lists zero rows
// even if drafts or an entry row exist, so unsaved drafts never appear as the
// level's entire dataset. Position-based reads (`count`, `positionOf`,
// `between`, `referencesBetween`, `nearestCursorRowId`, `idsAmong`) inspect
// only listed rows, while identity lookups (`byId`, `byKey`, `rowIdsAbove`,
// `canExpandRow`) inspect hidden rows as well. No read finds a new row that is not
// listed. Only `replacePending` and `setEntryRowKey` still update it.
//
// Expansion state is stored outside this module, so callers pass `ExpandedRows`
// into updates that compute listed rows (`replaceNodes`, `relist`, `putSaved`,
// and `removeRowListedForCursor`).
//
// Example lifecycle:
//
//   let rows = ListedRows.create(path, pending, entryKey);
//   const fetched = ListedRows.replaceNodes(rows, { query, page }, answer, userEditsSavedDuringFetch, expanded, cursorKey);
//   if (fetched.ok) rows = fetched.rows;
//   rows = ListedRows.replacePending(rows, nextPending, changedKeys).rows;
//   rows = ListedRows.putSaved(rows, [saved], expanded).rows;
//   rows = ListedRows.relist(rows, nextExpanded).rows;

import {
  hasNodesUnder,
  NodeArrangement,
  NodeTable,
  nodesAbove,
  hideNodesUnderCollapsed,
  hideSameNodesAsBefore,
} from "../node-table";
import {
  canHoldCursor,
  capabilitiesFor,
  createDraftLevelRow,
  createLevelRow,
  depthOf,
  isAnchored,
  LevelPath,
  namespaceFor,
  PersistentMap,
  queryEquals,
  RowId,
  rowKindOf,
  type ColId,
  type DraftRow,
  type LevelRow,
  type NodeUpdate,
  type PageAnswer,
  type PageRequest,
  type PendingCell,
  type PendingRow,
  type PendingWrites,
  type Query,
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

/**
 * Immutable row state for a single open level. Read and update `ListedRows`
 * only through the exported functions in this module.
 */
export type ListedRows =
  | {
      /** `null` until the first `replaceNodes` call succeeds. */
      readonly loaded: null;
      /** Its `draftRows` are the level's new rows, which no read lists yet. */
      readonly listing: RowListing<null>;
      readonly sequence: RowSequence;
      /** Pending cell edits and removals (may reference rows not yet loaded). */
      readonly pending: Pick<PendingWrites, "cells" | "removes">;
    }
  | {
      /** All loaded data-source rows. Shares the same reference as `listing.nodes` when no row is hidden. */
      readonly loaded: NodeTable | NodeArrangement;
      readonly listing: RowListing<NodeTable | NodeArrangement>;
      /** Query that `loaded` was fetched with. */
      readonly query: Query;
      /** Page of the list that `loaded` is, or `null` when it is the whole list. */
      readonly page: PageAnswer | null;
      /** Every new row of the level, with the entry row last. `listing.draftRows` has all of them or none. */
      readonly newRows: readonly DraftRow[];
      readonly sequence: RowSequence;
      /** Pending cell edits and removals (may reference rows not currently in `loaded`). */
      readonly pending: Pick<PendingWrites, "cells" | "removes">;
      /** Key of the row absent from the last fetch answer but kept listed while the cursor stays on or under it, or `null` when none is retained. */
      readonly rowKeyListedForCursor: RowKey | null;
      /** Cached `RowNode` copies with pending cell values applied. Each entry keeps its reference until its base node or pending edits change so unchanged rows do not re-render. */
      readonly nodesWithPending: PersistentMap<RowKey, RowNode>;
    };

/**
 * Snapshot of which rows are listed and in what order. Keeps the same reference
 * until rows are added, removed, reordered, hidden, shown, or change `kind`,
 * `variant`, `depth`, or `canExpandDetails`. Read it only through `count`, `positionOf`,
 * `referencesBetween` and `siblingPlaces`.
 */
export type RowSequence = {
  /** Listing snapshot from when the sequence last changed (cell values inside it may be older than `ListedRows`). */
  readonly listing: RowListing<null> | RowListing<NodeTable | NodeArrangement>;
};

/** Lightweight row descriptor returned by `referencesBetween` so a renderer can mount rows without reading cell values. */
export type RowReference = {
  readonly id: RowId;
  readonly kind: RowKind;
  readonly variant?: string;
};

/**
 * Where each row of a `RowSequence` stands among its siblings, by its position in the
 * sequence. Siblings are the listed rows at one depth with no shallower row between them.
 */
export type SiblingPlaces = {
  /** Number of the row among its siblings, from 1. */
  readonly numbers: Uint32Array;
  /** How many siblings there are, with the row itself. */
  readonly counts: Uint32Array;
};

/** Tells `ListedRows` whether a row with descendants is expanded. Pass `"every"` when all rows are expanded to skip per-row checks. */
export type ExpandedRows = "every" | ((rowId: RowId) => boolean);

/** Result of a `ListedRows` update. When nothing changed, `change` is `null` and `rows` keeps its previous reference. */
export type ListedRowsTransition = { readonly rows: ListedRows; readonly change: RowsChange | null };

/** Result of `replaceNodes`, returning either the next `ListedRows` and its change record, or a validation `error`. */
export type ReplaceNodesResult =
  | ({ readonly ok: true } & ListedRowsTransition)
  /** Returned when the answer's nodes or page are invalid and cannot be listed. */
  | { readonly ok: false; readonly error: Error };

// ============================================================================
// Constructors
// ============================================================================

/**
 * Creates an unloaded `ListedRows` for `path` (`loaded: null`). Pass any
 * pre-existing `pending` writes from `DataSync` (for example when a level
 * reopens), and pass an `entryRowKey` from `createDraftKey` if the level
 * displays an entry row (or `null` otherwise).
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

/** Returns `rows.sequence`, whose reference stays equal across value-only updates so renderers can skip list reconciliation. */
export function sequence(rows: ListedRows): RowSequence {
  return rows.sequence;
}

/** Returns `true` once the level has received a valid fetch answer (including an empty one). */
export function isLoaded(rows: ListedRows): boolean {
  return rows.loaded !== null;
}

/** Returns the query that the loaded rows were fetched with, or `null` before the first fetch answer. */
export function query(rows: ListedRows): Query | null {
  return rows.loaded === null ? null : rows.query;
}

/** Returns the page that the loaded rows are, or `null` when they are the whole list or none are loaded. */
export function page(rows: ListedRows): PageAnswer | null {
  return rows.loaded === null ? null : rows.page;
}

/**
 * Returns `true` when the loaded rows were fetched with another query or page than
 * `askedQuery` and `askedPage`. They are, from when the user sorts, filters or turns
 * the page until the new rows come. They are not while the level reads the same list
 * again, as after a save. Three things depend on the difference:
 *
 * - The rows on screen are dimmed while the new ones are fetched, because they are not
 *   what the user asked for. After a save they are, and are not dimmed.
 * - An answer that leaves out the cursor's row takes it away, because the user asked for
 *   other rows. When the same list is read again the row stays until the cursor leaves it.
 * - The rows above each match of a new search are expanded, so that the match is seen.
 *   Reading the same search again leaves collapsed what the user collapsed since.
 *
 * Rows without a page are the whole list, so for them only the query counts. Returns
 * `false` before the first fetch answer, when there are no old rows.
 */
export function areOfOldQueryOrPage(rows: ListedRows, askedQuery: Query, askedPage: PageRequest): boolean {
  if (rows.loaded === null) return false;
  return !queryEquals(rows.query, askedQuery) || (rows.page !== null && rows.page.number !== askedPage.number);
}

/** Returns the number of listed rows (`0` before the first fetch answer). */
export function count({ listing }: ListedRows | RowSequence): number {
  return listing.nodes === null ? 0 : NodeTable.count(listing.nodes) + listing.draftRows.length;
}

/** Returns the `RowKey` of the entry row, or `null` if the level has none or does not list its new rows. */
export function entryRowKey(rows: ListedRows): RowKey | null {
  return entryRowOf(rows.listing.draftRows)?.rowKey ?? null;
}

/** Returns `true` when `rowId` is the entry row: the blank row, which is no row yet because nothing was written in it. */
export function isEntryRow(rows: ListedRows, rowId: RowId): boolean {
  return RowId.rowKey(rowId) === entryRowKey(rows);
}

/** Returns the pending cell write for `(rowId, colId)` on a data-source row, or `undefined` if none exists. */
export function pendingCellAt(rows: ListedRows, rowId: RowId, colId: ColId): PendingCell | undefined {
  return rows.pending.cells.get(RowId.rowKey(rowId))?.get(colId);
}

/** Returns the pending removal for a data-source row, or the pending insert for a submitted draft row (`undefined` for unsubmitted drafts and entry rows). */
export function pendingRowAt(rows: ListedRows, rowId: RowId): PendingRow | undefined {
  const rowKey = RowId.rowKey(rowId);
  const draftRow = findDraftRowByKey(rows.listing, rowKey);
  if (!draftRow) return rows.pending.removes.get(rowKey);
  const { writeId, state } = draftRow;
  return writeId === null || state.status === "editing" ? undefined : { writeId, state };
}

/** Returns `true` when the row's insert or removal is currently queued or in flight (while saving, the row cannot be edited, submitted, or removed). */
export function isRowBeingSaved(rows: ListedRows, rowId: RowId): boolean {
  return pendingRowAt(rows, rowId)?.state.status === "saving";
}

/** Returns the 0-based index of `rowId` among listed rows, or `-1` if unloaded, hidden, or absent. */
export function positionOf({ listing }: ListedRows | RowSequence, rowId: RowId): number {
  if (listing.nodes === null) return -1;
  const closingStart = closingRowsStartOf(listing.nodes);
  const position = positionOfKey(listing, closingStart, RowId.rowKey(rowId));
  if (position < 0) return -1;
  // Verify full `RowId` because another level or row kind can share the same `rowKey`.
  const [reference] = readReferences(listing, closingStart, position, position + 1);
  return reference.id === rowId ? position : -1;
}

/** Returns the `LevelRow` for `rowId` (listed or hidden) with pending edits overlaid, or `undefined` if unloaded or absent. */
export function byId(rows: ListedRows, rowId: RowId): LevelRow | undefined {
  const row = byKey(rows, RowId.rowKey(rowId));
  // Verify full `RowId` because another level or row kind can share the same `rowKey`.
  return row?.id === rowId ? row : undefined;
}

/** Returns the `LevelRow` for `rowKey` (listed, hidden, draft, or entry row) with pending edits overlaid, or `undefined` if unloaded or absent. */
export function byKey(rows: ListedRows, rowKey: RowKey): LevelRow | undefined {
  if (rows.loaded === null) return undefined;
  const node = NodeTable.byKey(rows.loaded, rowKey);
  if (node) return ownRowOf(rows, node);
  const draftRow = findDraftRowByKey(rows.listing, rowKey);
  return draftRow && draftLevelRowOf(rows.listing.path, draftRow);
}

/** Returns the `RowKey` retained only for the cursor after being omitted by the last fetch answer, or `null` when none is retained. */
export function rowKeyListedForCursor(rows: ListedRows): RowKey | null {
  return rows.loaded === null ? null : rows.rowKeyListedForCursor;
}

/** Returns `true` when at least one loaded row is hidden under a collapsed row. */
export function hasHiddenRows(rows: ListedRows): boolean {
  return rows.loaded !== null && rows.loaded !== rows.listing.nodes;
}

/** Returns `true` when `rowId` is loaded in this level and currently hidden under a collapsed row. */
export function isHidden(rows: ListedRows, rowId: RowId): boolean {
  if (!hasHiddenRows(rows)) return false;
  return positionOf(rows, rowId) < 0 && byId(rows, rowId) !== undefined;
}

/** Returns the listed collapsed ancestor row that hides `rowId`, or `undefined` when `rowId` is not hidden. */
export function rowIdHiding(rows: ListedRows, rowId: RowId): RowId | undefined {
  if (!isHidden(rows, rowId)) return undefined;
  // Walk ancestors nearest-first. Any collapsed ancestor between `rowId` and the listed one is itself hidden, so the first listed ancestor is the one visible in the list.
  return rowIdsAbove(rows, rowId).find((above) => positionOf(rows, above) >= 0);
}

/** Returns the expandable ancestor `RowId`s above `rowId` in `loaded`, nearest first (listed or hidden), excluding row kinds that cannot expand. Returns `[]` if unloaded or if `rowId` is not in `loaded`. */
export function rowIdsAbove(rows: ListedRows, rowId: RowId): readonly RowId[] {
  if (rows.loaded === null) return [];
  const position = NodeTable.positionOf(rows.loaded, RowId.rowKey(rowId));
  if (position < 0) return [];
  return nodesAbove(rows.loaded, position)
    .filter(canBeExpanded)
    .map((node) => rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey));
}

/** Returns the loaded rows that did not match the search themselves, and are there only because a row under them did (`RowNode.isListedOnlyForSearchResultDescendant`). Reads every loaded row. */
export function rowIdsListedOnlyForSearchResultDescendant(rows: ListedRows): readonly RowId[] {
  const rowIds: RowId[] = [];
  if (rows.loaded === null) return rowIds;
  NodeTable.scan(rows.loaded, (nodes) => {
    for (const node of nodes) {
      if (node.isListedOnlyForSearchResultDescendant)
        rowIds.push(rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey));
    }
  });
  return rowIds;
}

/** Returns `true` when `rowId` (listed or hidden) belongs to an expandable row kind and has at least one deeper row directly below it in `loaded`. */
export function canExpandRow(rows: ListedRows, rowId: RowId): boolean {
  if (rows.loaded === null) return false;
  const position = NodeTable.positionOf(rows.loaded, RowId.rowKey(rowId));
  const node = NodeTable.at(rows.loaded, position);
  return node !== undefined && canBeExpanded(node) && hasNodesUnder(rows.loaded, position);
}

/** Returns a view of `rows` with all loaded rows listed (ignoring collapsed rows) so position-based reads can inspect hidden rows. Returns `rows` unchanged if unloaded or no rows are hidden. */
export function listEveryLoadedRow(rows: ListedRows): ListedRows {
  if (rows.loaded === null || rows.loaded === rows.listing.nodes) return rows;
  return { ...rows, listing: { ...rows.listing, nodes: rows.loaded } };
}

/** Returns the listed `LevelRow`s (with pending edits overlaid) at positions `[from, to)`, clamped to `[0, count(rows))`. Returns `[]` if unloaded. */
export function between(rows: ListedRows, from: number, to: number): readonly LevelRow[] {
  if (rows.loaded === null) return [];
  const { path, nodes } = rows.listing;
  return readRange(
    rows.listing,
    closingRowsStartOf(nodes),
    from,
    to,
    (node) => ownRowOf(rows, node),
    (draftRow) => draftLevelRowOf(path, draftRow),
  );
}

/** Returns the `RowReference`s at positions `[from, to)` from `rowSequence`, clamped to `[0, count(rowSequence))`. Returns `[]` if unloaded. */
export function referencesBetween(rowSequence: RowSequence, from: number, to: number): readonly RowReference[] {
  const { listing } = rowSequence;
  if (listing.nodes === null) return [];
  return readReferences(listing, closingRowsStartOf(listing.nodes), from, to);
}

/** Returns where every listed row stands among its siblings. Runs over all rows of `rowSequence`, so keep the result for as long as the sequence is the same. */
export function siblingPlaces(rowSequence: RowSequence): SiblingPlaces {
  const { listing } = rowSequence;
  const depths =
    listing.nodes === null ? [] : readRange(listing, closingRowsStartOf(listing.nodes), 0, Infinity, depthOf, () => 0);
  const numbers = new Uint32Array(depths.length);
  const counts = new Uint32Array(depths.length);

  // The nearest sibling passed so far, by depth. A row ends the siblings deeper than itself.
  let siblingAtDepth: (number | undefined)[] = [];
  depths.forEach((depth, position) => {
    siblingAtDepth.length = Math.min(siblingAtDepth.length, depth + 1);
    const above = siblingAtDepth[depth];
    numbers[position] = above === undefined ? 1 : numbers[above] + 1;
    siblingAtDepth[depth] = position;
  });

  // Upward, the last sibling has the count, and each one above it takes it over.
  siblingAtDepth = [];
  for (let position = depths.length - 1; position >= 0; position--) {
    const depth = depths[position];
    siblingAtDepth.length = Math.min(siblingAtDepth.length, depth + 1);
    const below = siblingAtDepth[depth];
    counts[position] = below === undefined ? numbers[position] : counts[below];
    siblingAtDepth[depth] = position;
  }
  return { numbers, counts };
}

/** Returns whether the user can select the row and row-level operations can target it: its kind allows both, and it is not the entry row, which is no row yet. */
export function isSelectable(rows: ListedRows, { id, kind }: Pick<RowReference, "id" | "kind">): boolean {
  return isRowKeySelectable(rows, RowId.rowKey(id), kind);
}

/** Returns the `RowId`s of the rows at positions `[from, to)` that `isSelectable` allows, in listed order. */
export function selectableRowIdsBetween(rows: ListedRows, from: number, to: number): readonly RowId[] {
  return referencesBetween(rows.sequence, from, to)
    .filter((reference) => isSelectable(rows, reference))
    .map(({ id }) => id);
}

/** Returns how many listed rows `isSelectable` allows. Goes over every row, and makes no `RowId`, because in a long level that takes most of the time. */
export function selectableRowCount(rows: ListedRows): number {
  const { listing } = rows;
  if (listing.nodes === null) return 0;
  return readRange(
    listing,
    closingRowsStartOf(listing.nodes),
    0,
    Infinity,
    (node) => isRowKeySelectable(rows, node.rowKey, rowKindOf(node)),
    ({ rowKey }) => isRowKeySelectable(rows, rowKey, "draft"),
  ).filter(Boolean).length;
}

/** Walks listed rows from `position` in `direction` (`"down"` or `"up"`) and returns the first `RowId` whose row kind can hold a cursor at `at` (`"row"` or `"cell"`), or `undefined` if none matches or the level is unloaded. */
export function nearestCursorRowId(
  rows: ListedRows,
  position: number,
  direction: "down" | "up",
  at: "row" | "cell",
): RowId | undefined {
  const { listing } = rows;
  if (listing.nodes === null) return undefined;
  // Find the closing rows before the loop: a cursor on whole rows passes over each of them.
  const closingStart = closingRowsStartOf(listing.nodes);
  const towards = direction === "down" ? 1 : -1;
  for (let next = position; ; next += towards) {
    const reference = readReferences(listing, closingStart, next, next + 1).at(0);
    if (reference === undefined) return undefined;
    if (canHoldCursor(reference.kind, at)) return reference.id;
  }
}

/** Returns the subset of `candidates` currently listed in `rows`, sorted in listed order (or every listed `RowId` when `candidates` is `"all"`). Returns `[]` if unloaded. */
export function idsAmong(rows: ListedRows, candidates: SomeRows<RowId>): readonly RowId[] {
  const { listing } = rows;
  if (listing.nodes === null) return [];
  if (candidates === "all") {
    return readReferences(listing, closingRowsStartOf(listing.nodes), 0, count(rows)).map(({ id }) => id);
  }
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
 * Replaces the level's loaded rows with those of `answer`, a data source's
 * answer to a fetch with `asked`, while preserving existing pending writes and
 * new rows. `answer.nodes` must be a `RowNode[]`, `NodeTable`, or
 * `NodeArrangement`, and `answer.page` a `PageAnswer` with the number asked for,
 * or absent when the answer is the whole list. Returns `{ ok: false, error }`
 * if either is not.
 *
 * Lists the new rows only when the answer is the end of the list: it has no
 * page, or its page is the last. They are also listed while `rowKeyCursorStaysOn`
 * is one of them. Otherwise a user who adds rows one after another would, once a
 * saved one fills the page, go on typing in an existing row.
 *
 * Puts `userEditsSavedDuringFetch` (oldest first) in the fetched rows, because
 * the server may have read those rows before it saved the edits.
 *
 * If the level was already loaded and `rowKeyCursorStaysOn` is omitted by the
 * answer, reinserts that row from the previous `loaded` table so an arriving
 * fetch does not pull the cursor onto another row while the user is typing
 * (for example after filtering out an edited row). That row is recorded in
 * `rowKeyListedForCursor` until a later answer includes it or the cursor leaves
 * it and `removeRowListedForCursor` removes it.
 *
 * Change detection compares `RowNode` references:
 * - `"sequence"`: rows were added, removed, or moved, or any row (even hidden)
 *   changed `kind`, `variant`, `depth`, or `canExpandDetails`.
 * - `"values"`: only cell values changed, reporting the affected `rowIds` (or
 *   `"all"` when many changed).
 * - `null`: nothing changed.
 *
 * On the first answer, an empty result with no drafts reports `{ kind: "values",
 * rowIds: [] }`, whereas any loaded or draft rows report `{ kind: "sequence" }`.
 */
export function replaceNodes(
  rows: ListedRows,
  asked: { readonly query: Query; readonly page: PageRequest },
  answer: { readonly nodes: unknown; readonly page?: unknown },
  userEditsSavedDuringFetch: readonly Saved[],
  expandedRows: ExpandedRows,
  rowKeyCursorStaysOn: RowKey | null,
): ReplaceNodesResult {
  // Build a `NodeTable` if the answer's nodes are not one already. The current rows are
  // passed in so that the new table can share their storage, because
  // `replaceOwnRows` below can then skip the parts that did not change.
  const parsed = parseIncomingNodes(answer.nodes, rows.loaded, rows.listing.path);
  if (!parsed.ok) return parsed;
  let fetched = parsed.nodes;

  const parsedPage = parseIncomingPage(answer.page, asked.page, rows.listing.path);
  if (!parsedPage.ok) return parsedPage;
  const { page } = parsedPage;

  // The new rows stand at the end of the list, and stay while the cursor is on one of them.
  const isCursorOnNewRow = newRowsOf(rows).some(({ rowKey }) => rowKey === rowKeyCursorStaysOn);
  const isListingNewRows = page === null || page.isLast || isCursorOnNewRow;

  // While this fetch was out, the user may have edited rows (or the host application
  // may have, through the runtime). The server has saved those edits, but it may have
  // read the fetched rows before that, so put the edits in the fetched rows too.
  // Otherwise the user would see the old values come back.
  fetched = putUserEditsInNodes(fetched, userEditsSavedDuringFetch, isListingNewRows);

  // On the first fetch there are no current rows to replace, so list the fetched ones.
  if (rows.loaded === null) {
    return { ok: true, ...loadFirstAnswer(rows, fetched, asked.query, page, isListingNewRows, expandedRows) };
  }

  // Keep the row that the cursor stays on. If the fetch left it out, it would
  // otherwise disappear while the user is on it or typing in it.
  const cursorNode = rowKeyCursorStaysOn === null ? undefined : NodeTable.byKey(rows.loaded, rowKeyCursorStaysOn);
  const isCursorRowLeftOut = cursorNode !== undefined && !NodeTable.byKey(fetched, cursorNode.rowKey);
  if (isCursorRowLeftOut) fetched = putCursorRowBack(fetched, rows.loaded, cursorNode);

  // Replace the current rows with the fetched ones, and find out what changed.
  const replaced = replaceOwnRows(rows, fetched, expandedRows);
  const listed = listNewRows(replaced.rows, replaced.change, isListingNewRows);

  // Remember a row that was kept only for the cursor, because it has to go when the cursor leaves it.
  const listedForCursor = isCursorRowLeftOut ? cursorNode.rowKey : null;
  const kept = setRowKeyListedForCursor(listed.rows, listed.change, listedForCursor);

  // Remember what the rows were fetched with, so that the next answer can be told from one for another query or page.
  return { ok: true, ...setQueryAndPage(kept.rows, kept.change, asked.query, page) };
}

/** Recomputes listed rows from `loaded` using `expandedRows` after an expand or collapse. May scan every loaded row. Returns `{ rows, change: null }` if unloaded or if visibility did not change. */
export function relist(rows: ListedRows, expandedRows: ExpandedRows): ListedRowsTransition {
  if (rows.loaded === null) return { rows, change: null };
  const { loaded, listing } = rows;
  const nodes = listedNodesOf(listing.path, loaded, expandedRows);
  // Expanding a row that is itself hidden under a collapsed ancestor does not change listed nodes.
  if (NodeTable.change(listing.nodes, nodes) === null) return { rows, change: null };
  const next: LoadedRowListing = { ...listing, nodes };
  return { rows: { ...rows, listing: next, sequence: { listing: next } }, change: { kind: "sequence" } };
}

/**
 * Applies the confirmed saves of this level (`saved`, oldest first) directly
 * into `loaded`, without waiting for a refetch. The rows are the same as when
 * the saves are put in one at a time:
 * - `"values"`: updates the row's values in place without moving it, even if
 *   the data source sorts or filters by those columns.
 * - `"insert"`: adds the saved row at depth `0` (so it does not appear nested
 *   inside the last group) below the level's other rows and above its closing
 *   rows, or replaces it at its existing depth if a fetch already brought it
 *   in. A level that does not list its new rows adds none, because the saved row
 *   is at the end of the list too: the fetch of its page brings it. Removing the
 *   matching draft row happens separately in `replacePending`.
 * - `"remove"`: removes only the named row (deeper rows below it stay and
 *   become descendants of the preceding row) and clears `rowKeyListedForCursor`
 *   if it matches.
 *
 * Returns `{ rows, change: null }` when unloaded, or when `saved` has no row to
 * update or remove and no value that differs.
 */
export function putSaved(rows: ListedRows, saved: readonly Saved[], expandedRows: ExpandedRows): ListedRowsTransition {
  if (rows.loaded === null) return { rows, change: null };
  const replaced = replaceOwnRows(rows, putUserEditsInNodes(rows.loaded, saved, areNewRowsListed(rows)), expandedRows);
  const isRowListedForCursorRemoved = saved.some(
    (each) => each.kind === "remove" && each.rowKey === rows.rowKeyListedForCursor,
  );
  return isRowListedForCursorRemoved ? setRowKeyListedForCursor(replaced.rows, replaced.change, null) : replaced;
}

/** Removes `rowKeyListedForCursor` once the cursor leaves it, restoring the level to the last fetch answer. Returns `{ rows, change: null }` if unloaded or no row is retained. */
export function removeRowListedForCursor(rows: ListedRows, expandedRows: ExpandedRows): ListedRowsTransition {
  if (rows.loaded === null || rows.rowKeyListedForCursor === null) return { rows, change: null };
  const loaded = updateNodes(rows.loaded, [{ kind: "remove", rowKey: rows.rowKeyListedForCursor }]);
  const replaced = replaceOwnRows(rows, loaded, expandedRows);
  return setRowKeyListedForCursor(replaced.rows, replaced.change, null);
}

/**
 * Replaces the pending writes overlay with `pending`. Callers must include
 * every row whose pending writes changed in `changedRowKeys`, because only
 * those keys are updated in `nodesWithPending` and checked for `"values"`
 * changes.
 *
 * Keeps any existing entry row unless `pending.drafts` now includes its
 * `rowKey` (which happens when editing the entry row promotes it to a draft,
 * so the caller then assigns a new entry row via `setEntryRowKey`).
 *
 * When loaded, returns `{ kind: "sequence" }` if the listed draft keys or
 * order changed, and `{ kind: "values", rowIds }` otherwise. When unloaded,
 * stores the updated pending writes and returns `{ kind: "values", rowIds: [] }`.
 */
export function replacePending(
  rows: ListedRows,
  pending: PendingWrites,
  changedRowKeys: ReadonlySet<RowKey>,
): ListedRowsTransition {
  const { cells, removes, drafts } = pending;
  const entryRow = entryRowOf(newRowsOf(rows));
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

  const { rows: replaced, hasSequenceChanged } = replaceLoadedDraftRows(rows, incomingDraftRows);
  const next = recomputeNodesWithPending(rows, { ...replaced, pending: nextPending }, changedRowKeys);
  if (hasSequenceChanged) return { rows: next, change: { kind: "sequence" } };

  const rowIds: RowId[] = [];
  for (const rowKey of changedRowKeys) {
    const row = byKey(next, rowKey);
    if (row && hasRowPendingChanged(rows, next, rowKey)) rowIds.push(row.id);
  }
  return { rows: next, change: { kind: "values", rowIds } };
}

/** Replaces the entry row, or adds one below the drafts, using `rowKey` (from `createDraftKey`). Returns `{ rows, change: null }` if the entry row already has `rowKey`. */
export function setEntryRowKey(rows: ListedRows, rowKey: RowKey): ListedRowsTransition {
  if (entryRowKey(rows) === rowKey) return { rows, change: null };
  const drafts = newRowsOf(rows).filter(({ writeId }) => writeId !== null);
  const nextDraftRows = [...drafts, createEntryRow(rowKey)];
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
  /** New rows in the order they were made. The entry row is the one whose `writeId` is null. In a loaded level, `newRows` itself or `NO_NEW_ROWS`. */
  readonly draftRows: readonly DraftRow[];
};

type UnloadedRowListing = RowListing<null>;
type LoadedRowListing = RowListing<NodeTable | NodeArrangement>;
type UnloadedListedRows = Extract<ListedRows, { readonly loaded: null }>;
type LoadedListedRows = Extract<ListedRows, { readonly loaded: NodeTable | NodeArrangement }>;
type LoadedRowsTransition = { readonly rows: LoadedListedRows; readonly change: RowsChange | null };

type PendingRowCells = ReadonlyMap<ColId, PendingCell>;

const NO_PENDING_CELLS: PendingRowCells = new Map();
/** `listing.draftRows` of a loaded level that does not list its new rows. */
const NO_NEW_ROWS: readonly DraftRow[] = [];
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

/** Checks the `page` of an answer to a fetch of page `asked`. An answer without one is the whole list. */
function parseIncomingPage(
  page: unknown,
  asked: PageRequest,
  path: LevelPath,
): { readonly ok: true; readonly page: PageAnswer | null } | { readonly ok: false; readonly error: Error } {
  if (page === undefined) return { ok: true, page: null };
  const refuse = (problem: string) => ({ ok: false, error: new Error(`${formatPath(path)}: ${problem}`) }) as const;
  if (typeof page !== "object" || page === null) return refuse("the answer's page must be an object, or left out");
  const { number, isLast, pageCount }: { readonly [Field in keyof PageAnswer]?: unknown } = page;
  if (number !== asked.number)
    return refuse(`asked for page ${asked.number}, and the answer's page.number is ${number}`);
  if (typeof isLast !== "boolean") return refuse("the answer's page.isLast must be true or false");
  if (pageCount !== undefined && typeof pageCount !== "number")
    return refuse("the answer's page.pageCount must be a number");
  return { ok: true, page: { number: asked.number, isLast, pageCount } };
}

/** Transitions an unloaded level on its first answer, from which on `count` and the other reads see its rows. */
function loadFirstAnswer(
  rows: UnloadedListedRows,
  loaded: NodeTable | NodeArrangement,
  query: Query,
  page: PageAnswer | null,
  isListingNewRows: boolean,
  expandedRows: ExpandedRows,
): ListedRowsTransition {
  const { path, draftRows: newRows } = rows.listing;
  const draftRows = isListingNewRows ? newRows : NO_NEW_ROWS;
  const listedNodes = listedNodesOf(path, loaded, expandedRows);
  const listing: LoadedRowListing = { path, nodes: listedNodes, draftRows };
  const hasListedRows = NodeTable.count(loaded) > 0 || draftRows.length > 0;
  const next: LoadedListedRows = {
    loaded,
    listing,
    query,
    page,
    newRows,
    sequence: hasListedRows ? { listing } : rows.sequence,
    pending: rows.pending,
    rowKeyListedForCursor: null,
    nodesWithPending: createNodesWithPending(loaded, rows.pending.cells),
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
    return { rows: recomputeNodesWithPending(rows, next, rows.pending.cells.keys()), change: { kind: "sequence" } };
  }

  // Only values changed, so the same rows stay hidden. `hideSameNodesAsBefore` avoids
  // rescanning every row when `loaded` shares table lineage with `rows.loaded`.
  const nodes =
    hideSameNodesAsBefore(loaded, rows.loaded, rows.listing.nodes) ?? listedNodesOf(path, loaded, expandedRows);
  const next: LoadedListedRows = { ...rows, loaded, listing: { path, nodes, draftRows } };
  if (change.positions === "all") {
    // Too many rows changed to enumerate individually, so rebuild pending overlays only for rows that have pending edits.
    return {
      rows: recomputeNodesWithPending(rows, next, rows.pending.cells.keys()),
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
  return { rows: recomputeNodesWithPending(rows, next, rowKeys), change: { kind: "values", rowIds } };
}

/**
 * Reinserts `cursorNode`, a row of `previous` that `fetched` omits, into `fetched`.
 *
 * Places the row under its nearest ancestor from `previous` that also appears
 * in `fetched` (or at depth `0` if none survived), immediately before the
 * first surviving sibling that followed it under that ancestor (or at the end
 * of that ancestor's subtree). That placement prevents the retained row from
 * appearing inside a different group or adopting rows from a neighboring group.
 *
 * At depth `0` the end is above the closing rows of `fetched`, and a summary is
 * never the ancestor. So the row never comes below a total, which would
 * otherwise no longer end the level and would be listed above the entry row.
 *
 * Example when `f` is omitted and its group moved to the end:
 *
 *   previous   Open: e f   Paid: g
 *   fetched    Paid: g   Open: e
 *   returned   Paid: g   Open: e f
 *
 * Example when `b` is omitted and the level has a new total:
 *
 *   previous   a b
 *   fetched    a Total
 *   returned   a b Total
 */
function putCursorRowBack(
  fetched: NodeTable | NodeArrangement,
  previous: NodeTable | NodeArrangement,
  cursorNode: RowNode,
): NodeTable | NodeArrangement {
  const positionBefore = NodeTable.positionOf(previous, cursorNode.rowKey);
  const above = nodesAbove(previous, positionBefore).find((each) => {
    const eachInFetched = NodeTable.byKey(fetched, each.rowKey);
    return eachInFetched !== undefined && canBeExpanded(eachInFetched);
  });
  const aboveInFetched = above && NodeTable.byKey(fetched, above.rowKey);
  // `[from, to)` spans the subtree under `aboveInFetched` in `fetched`, or every row above the closing rows.
  let depth = 0;
  let from = 0;
  let to = closingRowsStartOf(fetched);
  if (aboveInFetched !== undefined) {
    depth = depthOf(aboveInFetched) + 1;
    from = NodeTable.positionOf(fetched, aboveInFetched.rowKey) + 1;
    to = from;
    let under = NodeTable.at(fetched, to);
    while (under !== undefined && depthOf(under) >= depth) under = NodeTable.at(fetched, ++to);
  }

  let insertBeforePosition = to;
  for (let next = positionBefore + 1; ; next++) {
    const below = NodeTable.at(previous, next);
    if (below === undefined || (above !== undefined && depthOf(below) <= depthOf(above))) break;
    const position = NodeTable.positionOf(fetched, below.rowKey);
    const belowInFetched = NodeTable.at(fetched, position);
    if (belowInFetched === undefined || position < from || position >= to) continue;
    // Skip rows deeper than `depth` after `from`, because inserting before a deeper row would pull it out from under its parent.
    if (position !== from && depthOf(belowInFetched) !== depth) continue;
    insertBeforePosition = position;
    break;
  }
  return NodeTable.insertNodeBefore(fetched, insertBeforePosition, setNodeDepth(cursorNode, depth));
}

/** Lists all of the level's new rows or none of them. */
function listNewRows(rows: LoadedListedRows, change: RowsChange | null, isListed: boolean): LoadedRowsTransition {
  const draftRows = isListed ? rows.newRows : NO_NEW_ROWS;
  if (rows.listing.draftRows === draftRows) return { rows, change };
  const listing: LoadedRowListing = { ...rows.listing, draftRows };
  // A level that has no new rows lists the same rows either way.
  if (rows.newRows.length === 0)
    return { rows: { ...rows, listing }, change: change ?? { kind: "values", rowIds: [] } };
  return { rows: { ...rows, listing, sequence: { listing } }, change: { kind: "sequence" } };
}

/** Whether the level lists its new rows: `listing.draftRows` is either `newRows` itself or `NO_NEW_ROWS`. */
function areNewRowsListed({ listing, newRows }: LoadedListedRows): boolean {
  return listing.draftRows === newRows;
}

/** The level's new rows, listed or not. */
function newRowsOf(rows: ListedRows): readonly DraftRow[] {
  return rows.loaded === null ? rows.listing.draftRows : rows.newRows;
}

/** Records what the loaded rows were fetched with. A change of that alone names no row. */
function setQueryAndPage(
  rows: LoadedListedRows,
  change: RowsChange | null,
  query: Query,
  page: PageAnswer | null,
): LoadedRowsTransition {
  const isSamePage =
    rows.page?.number === page?.number &&
    rows.page?.isLast === page?.isLast &&
    rows.page?.pageCount === page?.pageCount;
  if (rows.query === query && isSamePage) return { rows, change };
  return { rows: { ...rows, query, page }, change: change ?? { kind: "values", rowIds: [] } };
}

/** Updates `rowKeyListedForCursor` and includes both the old and new keys in `"values"` changes because the cursor-retained indicator changed on both rows. */
function setRowKeyListedForCursor(
  rows: LoadedListedRows,
  change: RowsChange | null,
  rowKey: RowKey | null,
): LoadedRowsTransition {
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

/** `rows` with `incomingDraftRows` as its new rows, keeping unchanged objects and updating `sequence` when listed keys changed. */
function replaceLoadedDraftRows(
  rows: LoadedListedRows,
  incomingDraftRows: readonly DraftRow[],
): { readonly rows: LoadedListedRows; readonly hasSequenceChanged: boolean } {
  const { listing } = rows;
  const kept = keepUnchangedDraftRows(rows.newRows, incomingDraftRows);
  if (!areNewRowsListed(rows)) return { rows: { ...rows, newRows: kept }, hasSequenceChanged: false };

  const next: LoadedRowListing = { ...listing, draftRows: kept };
  const isInPlace =
    kept.length === listing.draftRows.length &&
    kept.every(({ rowKey }, index) => rowKey === listing.draftRows[index].rowKey);
  if (isInPlace) return { rows: { ...rows, listing: next, newRows: kept }, hasSequenceChanged: false };
  return { rows: { ...rows, listing: next, newRows: kept, sequence: { listing: next } }, hasSequenceChanged: true };
}

function createEntryRow(rowKey: RowKey): DraftRow {
  return { rowKey, writeId: null, values: {}, state: { status: "editing" } };
}

function entryRowOf(draftRows: readonly DraftRow[]): DraftRow | undefined {
  const last = draftRows.at(-1);
  return last?.writeId === null ? last : undefined;
}

/** The rule of `isSelectable`, for a caller that has made no `RowId`. */
function isRowKeySelectable(rows: ListedRows, rowKey: RowKey, kind: RowKind): boolean {
  return capabilitiesFor(kind).isSelectable && rowKey !== entryRowKey(rows);
}

/** Data sync makes a new `DraftRow` each time, but keeps its `values` and `state` until they change. */
function draftRowEquals(before: DraftRow, after: DraftRow): boolean {
  return before.writeId === after.writeId && before.values === after.values && before.state === after.state;
}

function hasRowPendingChanged(before: LoadedListedRows, after: LoadedListedRows, rowKey: RowKey): boolean {
  return (
    !hasSameCells(before.pending.cells.get(rowKey), after.pending.cells.get(rowKey)) ||
    !hasSameWrite(before.pending.removes.get(rowKey), after.pending.removes.get(rowKey)) ||
    findDraftRowByKey(before.listing, rowKey) !== findDraftRowByKey(after.listing, rowKey)
  );
}

/** Creates `nodesWithPending` for a level's first answer, from any pending cell edits it already had. */
function createNodesWithPending(
  loaded: NodeTable | NodeArrangement,
  cellsByRow: PendingWrites["cells"],
): PersistentMap<RowKey, RowNode> {
  let overlaid = PersistentMap.empty<RowKey, RowNode>();
  for (const [rowKey, cells] of cellsByRow) {
    const node = NodeTable.byKey(loaded, rowKey);
    if (node) overlaid = overlaid.set(rowKey, overlayPendingCells(node, cells));
  }
  return overlaid;
}

/**
 * Updates `nodesWithPending` on `after` only for `rowKeys` (rows whose base
 * node or pending edits may differ from `before`), so that saving one cell does
 * not visit every row that has pending edits.
 */
function recomputeNodesWithPending(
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
    nodesWithPending = nodesWithPending.set(rowKey, overlayPendingCells(node, cells));
  }
  return { ...after, nodesWithPending };
}

/** Returns `node` with the user's unsaved edits in `cells` shown over its saved values. */
function overlayPendingCells(node: RowNode, cells: PendingRowCells): RowNode {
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

/**
 * Puts the saved `userEdits` (oldest first) in `nodes`: new values, new rows
 * above the closing rows, and removed rows. No other row moves. New rows are
 * left out unless `isListingNewRows`. Returns `nodes` itself when the edits
 * change nothing.
 *
 * Neighbouring edits of one kind go in as one update, so a commit is one update,
 * because all its writes are of one kind. Edits of another kind go in after it,
 * because they depend on the rows it leaves: when the last record is removed, an
 * opening balance becomes a closing row, and the next new row goes above it.
 */
function putUserEditsInNodes(
  nodes: NodeTable | NodeArrangement,
  userEdits: readonly Saved[],
  isListingNewRows: boolean,
): NodeTable | NodeArrangement {
  let edited = nodes;
  let from = 0;
  while (from < userEdits.length) {
    let to = from + 1;
    while (to < userEdits.length && userEdits[to].kind === userEdits[from].kind) to++;
    edited = putUserEditsOfOneKindInNodes(edited, userEdits.slice(from, to), isListingNewRows);
    from = to;
  }
  return edited;
}

/** Puts `userEdits`, which are all of one kind, in `nodes` as one update. */
function putUserEditsOfOneKindInNodes(
  nodes: NodeTable | NodeArrangement,
  userEdits: readonly Saved[],
  isListingNewRows: boolean,
): NodeTable | NodeArrangement {
  // Look for rows in the whole table, because a filter may leave them out of the arrangement.
  const table = NodeTable.is(nodes) ? nodes : NodeArrangement.tableOf(nodes);
  // The closing rows are those of the arrangement, because its table may have rows after them that a filter leaves out.
  const firstClosingRow = NodeTable.at(nodes, closingRowsStartOf(nodes));

  const updates: NodeUpdate[] = [];
  // Each updated row as `updates` leaves it so far, undefined once removed, because a later edit builds on it.
  const updatedNodes = new Map<RowKey, RowNode | undefined>();
  for (const userEdit of userEdits) {
    const rowKey = userEdit.kind === "insert" ? userEdit.node.rowKey : userEdit.rowKey;
    const existing = updatedNodes.has(rowKey) ? updatedNodes.get(rowKey) : NodeTable.byKey(table, rowKey);
    const update = updateOfSaved(existing, userEdit, isListingNewRows, firstClosingRow?.rowKey);
    if (update === null) continue;
    updates.push(update);
    updatedNodes.set(rowKey, update.kind === "remove" ? undefined : update.node);
  }
  return updateNodes(nodes, updates);
}

/** Replaces, inserts and removes nodes, as `updates` say, without moving any other. */
function updateNodes(nodes: NodeTable | NodeArrangement, updates: readonly NodeUpdate[]): NodeTable | NodeArrangement {
  const table = NodeTable.is(nodes) ? nodes : NodeArrangement.tableOf(nodes);
  const updated = NodeTable.update(table, updates);
  if (!updated.ok) throw new Error(updated.problem);
  return NodeTable.is(nodes) ? updated.table : NodeArrangement.replaceTableHoldingRowsInPlace(nodes, updated.table);
}

/** The update that puts `saved` in the level's rows, or null when that changes nothing. `existing` is the row that `saved` is of, if the level has it. */
function updateOfSaved(
  existing: RowNode | undefined,
  saved: Saved,
  isListingNewRows: boolean,
  firstClosingRowKey: RowKey | undefined,
): NodeUpdate | null {
  switch (saved.kind) {
    case "values":
      if (!existing || hasAllValues(existing, saved.values)) return null;
      return { kind: "replace", node: { ...existing, values: { ...existing.values, ...saved.values } } };
    case "insert":
      if (existing) return { kind: "replace", node: setNodeDepth(saved.node, depthOf(existing)) };
      // A saved new row is at the end of the list, which is on another page.
      if (!isListingNewRows) return null;
      return { kind: "insert", node: setNodeDepth(saved.node, 0), beforeRowKey: firstClosingRowKey };
    case "remove":
      return existing ? { kind: "remove", rowKey: saved.rowKey } : null;
  }
}

function hasAllValues(node: RowNode, values: Readonly<Record<ColId, unknown>>): boolean {
  for (const colId of Object.keys(values)) {
    if (!Object.is(node.values[colId], values[colId])) return false;
  }
  return true;
}

/** Returns a copy of `node` at `depth`, or `node` itself when it is already there. */
function setNodeDepth(node: RowNode, depth: number): RowNode {
  return depthOf(node) === depth ? node : { ...node, depth };
}

/** `loaded` without the rows under a collapsed row. The same object when that leaves none out. */
function listedNodesOf(
  path: LevelPath,
  loaded: NodeTable | NodeArrangement,
  expandedRows: ExpandedRows,
): NodeTable | NodeArrangement {
  if (expandedRows === "every") return loaded;
  return hideNodesUnderCollapsed(
    loaded,
    (node) => !canBeExpanded(node) || expandedRows(rowIdOf(path, rowKindOf(node), node.rowKey)),
  );
}

/** Whether a row of the kind of `node` can hide the rows under it. An anchored row cannot. */
function canBeExpanded(node: RowNode): boolean {
  return capabilitiesFor(rowKindOf(node)).expansion !== "none";
}

/**
 * Returns the position in `nodes` of the first closing row, or the count of
 * `nodes` when it has none. The closing rows are the anchored rows at depth `0`
 * that end the level, such as a blank line and the total under it. A deeper one
 * is a group's, such as its subtotal, and stays with its group, and one with any
 * other row below it stays where the data source put it.
 */
function closingRowsStartOf(nodes: NodeTable | NodeArrangement): number {
  let start = NodeTable.count(nodes);
  while (start > 0) {
    const node = NodeTable.at(nodes, start - 1)!;
    if (!isAnchored(node) || depthOf(node) !== 0) break;
    start--;
  }
  return start;
}

function positionOfKey({ nodes, draftRows }: LoadedRowListing, closingStart: number, rowKey: RowKey): number {
  const position = NodeTable.positionOf(nodes, rowKey);
  if (position >= 0) return position < closingStart ? position : position + draftRows.length;
  const index = draftRows.findIndex((each) => each.rowKey === rowKey);
  return index >= 0 ? closingStart + index : -1;
}

function readReferences(
  listing: LoadedRowListing,
  closingStart: number,
  from: number,
  to: number,
): readonly RowReference[] {
  const { path } = listing;
  return readRange(
    listing,
    closingStart,
    from,
    to,
    (node) => referenceOf(path, rowKindOf(node), node),
    (draftRow) => referenceOf(path, "draft", draftRow),
  );
}

function referenceOf(path: LevelPath, kind: RowKind, { rowKey, variant }: RowNode | DraftRow): RowReference {
  return { id: rowIdOf(path, kind, rowKey), kind, variant };
}

/** The row of `node`, an own row, with its unsaved edits. */
function ownRowOf(rows: LoadedListedRows, node: RowNode): LevelRow {
  const rowId = rowIdOf(rows.listing.path, rowKindOf(node), node.rowKey);
  return createLevelRow(rowId, rows.nodesWithPending.get(node.rowKey) ?? node);
}

function draftLevelRowOf(path: LevelPath, draftRow: DraftRow): LevelRow {
  return createDraftLevelRow(rowIdOf(path, "draft", draftRow.rowKey), draftRow);
}

function findDraftRowByKey({ draftRows }: RowListing, rowKey: RowKey): DraftRow | undefined {
  return draftRows.find((each) => each.rowKey === rowKey);
}

/** Reads the rows listed from `from` up to `to`: the own rows above the closing rows, then the draft rows, then the closing rows. `closingStart` is `closingRowsStartOf` of the listing's nodes. */
function readRange<Value>(
  { nodes, draftRows }: LoadedRowListing,
  closingStart: number,
  from: number,
  to: number,
  readNode: (node: RowNode) => Value,
  readDraftRow: (draftRow: DraftRow) => Value,
): readonly Value[] {
  const end = Math.min(to, NodeTable.count(nodes) + draftRows.length);
  const draftEnd = closingStart + draftRows.length;
  const found: Value[] = [];
  let position = Math.max(0, from);
  for (; position < Math.min(end, closingStart); position++) found.push(readNode(NodeTable.at(nodes, position)!));
  for (; position < Math.min(end, draftEnd); position++) found.push(readDraftRow(draftRows[position - closingStart]));
  for (; position < end; position++) found.push(readNode(NodeTable.at(nodes, position - draftRows.length)!));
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
