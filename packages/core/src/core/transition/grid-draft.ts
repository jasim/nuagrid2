// Step-by-step builder (`GridDraft`) that constructs the next `DraftGridState`
// and collects `GridChange` entries during a single transition.
//
// `transition` creates one `GridDraft` from the current state, runs pre-validated
// command and effect-result handlers against it, and calls `finish()` to hand
// `{ state, changes, replyIds }` to `finalize`.
//
// Domain slices (`openLevels`, `rowsByLevel`, `sync`, `cursor`,
// `selectedRows`, and expansion maps) do not import each other, so `GridDraft`
// is the single coordinator that enforces cross-slice invariants after every
// step (cursor relocation, edit commit, touched-draft submission, cursor-retained
// row cleanup, pending overlays, detail-level open/close, and fetching stale
// mounted levels). The selected rows are the exception: `finish()` deselects
// once, after the last step, the rows that are no longer listed. Callers read
// `current()` to see the latest drafted state rather than keeping stale
// references across steps. `cross-slice-rules.test.ts` lists those rules, with
// one example of each.
//
// Example flow inside `transition`:
//
//   const draft = createGridDraft(state);
//   draft.endEdit(first.end);
//   draft.moveCursor(location, placement);
//   const { state: next, changes, replyIds } = draft.finish();
//
// Naming convention across the domain modules called here: past-tense functions
// record external results (`rowsFetched`, `rowsFetchFailed`), imperative
// functions perform grid actions (`markStale`, `followRows`), and `with*`
// functions return an updated copy of a value.

import { cellRangeOf, editableCellsOfRange, type CellInRange } from "../cell-range";
import {
  Cursor,
  type CellLocation,
  type CursorLocation,
  type CursorTransition,
  type EditReport,
  type FocusRowOutcome,
  type Placement,
} from "../cursor";
import {
  DataSync,
  type CellEdit,
  type PendingChange,
  type RowRemoval,
  type RowRenamed,
  type SyncTransition,
} from "../data-sync";
import { ListedRows, type ExpandedRows } from "../listed-rows";
import { cursorLocationOnRow, isLevelMounted, isLevelShown, isRowMounted } from "../movement";
import { OpenLevels, type LevelsChange, type MountedRange, type RowQuestions } from "../open-levels";
import type { EditEnd } from "../requests";
import {
  canHoldCursor,
  createDraftKey,
  Expansion,
  isCellEditable,
  LevelPath,
  PersistentMap,
  queryEquals,
  RowId,
  SelectedRows,
  type CellEditorStart,
  type ColId,
  type DraftRow,
  type PageRequest,
  type PromiseId,
  type Query,
  type RowKey,
  type RowsChange,
  type Saved,
  type SomeRows,
} from "../shared";
import type { DraftGridState, GridChange } from "./grid-state";

// ============================================================================
// Types
// ============================================================================

/** Mutable per-transition builder that applies cross-slice grid updates to an immutable `DraftGridState`. */
export type GridDraft = {
  /** Returns the latest drafted state. */
  current(): DraftGridState;
  /**
   * Allocates a `PromiseId` (returned via `finish().replyIds`) and starts an
   * immediate fetch for `path`, even if `path` is hidden. If `path` is not
   * open yet, opens it first along with sibling detail levels under its master
   * row (sibling levels stay stale until they are mounted).
   */
  refetchImmediate(path: LevelPath): void;
  /** Stores `query` and page 1 on the open level at `path`, ends a range in it, and fetches it as `refetchImmediate` does. */
  setQuery(path: LevelPath, query: Query): void;
  /** Stores `page` on the open level at `path`, ends a range in it, and fetches it as `refetchImmediate` does. */
  setPage(path: LevelPath, page: PageRequest): void;
  /**
   * Stores which rows of the open level at `path` are mounted, in a grid whose
   * renderer reports them. Cancels the fetches under the rows that left, and
   * opens and fetches the detail levels of the expanded rows that came. Costs the
   * rows that left and came, with what is mounted under them.
   */
  setMountedRows(path: LevelPath, rows: MountedRange): void;
  /** Opens the root level (initializing its `ListedRows` and `DataSync` entries) and starts its initial fetch. */
  openRoot(): void;
  /**
   * Queues pre-validated cell `cells` in `path`. When any cell targets the
   * level's entry row, promotes that entry row to a draft under the same key
   * and adds a new entry row below it with the next draft key in one step.
   */
  writeCells(path: LevelPath, cells: readonly CellEdit[]): void;
  /** Adds an unsubmitted draft row with `values` to `path`, below its other drafts, and stores its `rowId` in `replyIds`. */
  addDraft(path: LevelPath, values: DraftRow["values"]): void;
  /** Submits the draft row `rowKey` in `path` (must not already be saving) and stores its `promiseId` in `replyIds`. */
  submitDraft(path: LevelPath, rowKey: RowKey): void;
  /** Queues removals for `rows` in `path` (each key at most once, none currently saving) and stores their `promiseIds` in `replyIds`. */
  removeRows(path: LevelPath, rows: readonly RowRemoval[]): void;
  /** Runs `transitionSync`, stores the resulting `DataSync`, applies confirmed saves, row renames, and pending overlays to `rowsByLevel`, and starts fetches for stale mounted levels. */
  updateSync(transitionSync: (sync: DataSync) => SyncTransition): void;
  /**
   * Stores updated `rows` for `path`. Relocates the cursor first if `rows`
   * removes or disqualifies the cursor's row or an ancestor row (committing
   * any open edit on the affected row), expands any collapsed row in `rows`
   * that would hide the cursor, and on `"sequence"` changes reconciles detail
   * levels and fetches for newly mounted levels.
   */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /**
   * Stores a new `detailsExpansion` for `rowIds` in `path` (or every level when
   * `path` is `null`). Relocates the cursor up to the outermost collapsed
   * ancestor first if collapsing hides the cursor, then reconciles open detail
   * levels and starts fetches for stale levels that become mounted.
   */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /**
   * Stores a new `rowExpansion` for `rowIds` in `path` (or every level when
   * `path` is `null`) and relists affected levels. Relocates the cursor to the
   * outermost newly collapsed ancestor first if collapsing hides it, then opens
   * and fetches the detail levels of the rows listed again. In a grid whose
   * renderer reports its mounted rows, does so for the rows now at the mounted
   * positions, which a collapse changes too. Closes no level and ends no fetch.
   */
  setRowExpansion(rowExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /** Expands those of `rowIds`, rows of `path`, that are collapsed, as `setRowExpansion` does. Does nothing if none is. */
  expandRows(path: LevelPath, rowIds: readonly RowId[]): void;
  /**
   * Moves the cursor to a pre-validated `location` with `placement`, submitting
   * any touched draft row the cursor leaves.
   */
  moveCursor(location: CursorLocation, placement: Placement): void;
  /** Ends a `focusRow` that waits, allocates a `PromiseId` and stores the new one, which `continueFocusRow` carries out. */
  startFocusRow(rowId: RowId, colId: ColId | null, placement: Placement): void;
  /** Makes the `focusRow` that waits wait for the level at `path`, which has a fetch out for its first rows. */
  setWaitingMovePath(path: LevelPath): void;
  /** Ends the `focusRow` that waits with `outcome`, and leaves the cursor where it is. Does nothing if none waits. */
  endFocusRow(outcome: FocusRowOutcome): void;
  /** Fetches the first rows of `path`, whose master row is expanded, unless a fetch is out. Opens `path` first if it is not open. */
  fetchFirstRows(path: LevelPath): void;
  /** Moves the cursor to the pre-validated cell `to` of its own level as the end of a range, submitting any touched draft row it leaves. */
  extendRange(to: CellLocation, placement: Placement): void;
  /** Ends the range, and leaves the cursor where it is. */
  clearRange(): void;
  /** Selects or deselects the pre-validated `rowIds`, and leaves the other selected rows as they are. */
  setRowsSelected(rowIds: readonly RowId[], areSelected: boolean): void;
  /** Selects the pre-validated `rowIds`, and deselects every other row of the grid. */
  selectOnlyRows(rowIds: readonly RowId[]): void;
  /** Stores the row where the next run of selected rows starts. */
  setRowSelectionStart(rowId: RowId): void;
  /** Allocates a new edit ID and opens a cell editor on the cursor's current cell with `start` and `startValue` (caller must validate editability first). */
  openEdit(start: CellEditorStart, startValue: unknown): void;
  /** Stores the open editor's latest `report` on `cursor`. */
  reportEditValue(report: EditReport): void;
  /** Applies `end` (`"keep"`, `"cancel"`, or `"commit"`) to the open edit. Does nothing if no edit is open. */
  endEdit(end: EditEnd): void;
  /**
   * Disposes the grid, setting `life` to `"disposed"` and clearing open levels,
   * loaded rows, expansion state, cursor, and sync state so no host row data
   * remains referenced.
   */
  dispose(): void;
  /** Appends a `GridChange` not produced by a slice update (for example `hostError`). */
  recordChange(change: GridChange): void;
  /** Deselects the rows that the transition took off the list or whose level it hid. Returns the final drafted state, all recorded `GridChange` entries, and any `replyIds` allocated by the command. */
  finish(): GridDraftTransition & { readonly replyIds: ReplyIds };
};

/** Drafted next state (before `finalize` recomputes `effects`) and all `GridChange` entries recorded so far. */
export type GridDraftTransition = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
};

/** IDs allocated during a command and returned to the caller on `GridReply`. */
export type ReplyIds = {
  /** Allocated by `refetchImmediate`, `setQuery`, `setPage`, `submitDraft` and `focusRow` to track the fetch, save or move in `promiseEnded` notices. */
  readonly promiseId?: PromiseId;
  /** Allocated by `removeRows`, one `PromiseId` per removed row in input order. */
  readonly promiseIds?: readonly PromiseId[];
  /** Allocated by `addDraft` for the newly created draft row. */
  readonly rowId?: RowId;
};

// ============================================================================
// Constructors
// ============================================================================

/** Creates a `GridDraft` starting from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];
  let replyIds: ReplyIds = {};

  /**
   * Commits `step` to the draft and removes any row previously listed only for
   * the cursor if the step moved the cursor off it. Cleaning up after the full
   * step (rather than inside `moveCursorTo`) avoids removing a retained row
   * from a level whose rows are about to be replaced by the same step.
   */
  function advance(step: GridDraftTransition): void {
    const cursorBefore = Cursor.locationOf(state.cursor);
    storeStep(step);
    if (cursorBefore.at !== "none") storeStep(removeRowsListedForCursor(state, cursorBefore.rowId));
  }

  function storeStep(step: GridDraftTransition): void {
    state = step.state;
    // Loop instead of `changes.push(...step.changes)` to avoid overflowing the call stack when expanding many levels at once.
    for (const change of step.changes) changes.push(change);
  }

  function refetchImmediate(path: LevelPath): void {
    const promiseId = state.nextPromiseId;
    replyIds = { promiseId };
    advance(openAndRefetch({ ...state, nextPromiseId: promiseId + 1 }, path, promiseId));
  }

  function clearRange(): void {
    advance(storeCursor(state, Cursor.clearRange(state.cursor)));
  }

  /** The user's own sort, filter or page turn ends the range, whose two ends could otherwise move apart and take in rows the user never picked. */
  function clearRangeIn(path: LevelPath): void {
    const rangeStart = Cursor.rangeStartOf(state.cursor);
    if (rangeStart !== null && RowId.levelPath(rangeStart.rowId) === path) clearRange();
  }

  function endFocusRow(outcome: FocusRowOutcome): void {
    advance(storeCursor(state, Cursor.endWaitingMove(state.cursor, outcome)));
  }

  /** A `focusRow` that waits for the rows of `path` was for the query and page that the level had. */
  function cancelFocusRowIn(path: LevelPath): void {
    if (Cursor.waitingMoveOf(state.cursor)?.path === path) endFocusRow("cancelled");
  }

  return {
    current() {
      return state;
    },

    openRoot() {
      advance({ state: openRowsAndSync(state, OpenLevels.rootPath(state.openLevels)), changes: [] });
    },

    writeCells(path, cells) {
      advance(writeCellsIn(state, path, cells));
    },

    addDraft(path, values) {
      const draftNumber = state.nextDraftNumber;
      const rowKey = createDraftKey(draftNumber);
      replyIds = { rowId: RowId.createForEntity(path, rowKey) };
      advance(
        storeSync({ ...state, nextDraftNumber: draftNumber + 1 }, (sync) =>
          DataSync.addDraft(sync, path, { rowKey, values }),
        ),
      );
    },

    submitDraft(path, rowKey) {
      const promiseId = state.nextPromiseId;
      replyIds = { promiseId };
      advance(
        storeSync({ ...state, nextPromiseId: promiseId + 1 }, (sync) =>
          DataSync.submitDraft(sync, path, rowKey, promiseId),
        ),
      );
    },

    removeRows(path, rows) {
      const removals = rows.map((row, index) => ({ ...row, promiseId: state.nextPromiseId + index }));
      replyIds = { promiseIds: removals.map(({ promiseId }) => promiseId) };
      advance(
        storeSync({ ...state, nextPromiseId: state.nextPromiseId + rows.length }, (sync) =>
          DataSync.removeRows(sync, path, removals),
        ),
      );
    },

    updateSync(transitionSync) {
      advance(storeSync(state, transitionSync));
    },

    refetchImmediate,

    // Neither records a `GridChange` for the stored value: the fetch does for the level, whose effect and topic follow.
    setQuery(path, query) {
      state = { ...state, openLevels: OpenLevels.setQuery(state.openLevels, path, query) };
      clearRangeIn(path);
      cancelFocusRowIn(path);
      refetchImmediate(path);
    },

    setPage(path, page) {
      state = { ...state, openLevels: OpenLevels.setPage(state.openLevels, path, page) };
      clearRangeIn(path);
      cancelFocusRowIn(path);
      refetchImmediate(path);
    },

    setMountedRows(path, rows) {
      advance(replaceMountedRows(state, path, rows));
    },

    setRows(path, rows, change) {
      const before = state;
      advance(replaceRows(state, path, rows, change));
      // Value-only updates keep the same row identities and detail levels, while sequence changes can add, remove, or change row kinds.
      if (change.kind === "sequence") advance(reconcileLevelsAfterRowsMoved(before, state, path, "all"));
    },

    setDetailsExpansion(detailsExpansion, path, rowIds) {
      advance(replaceDetailsExpansion(state, detailsExpansion, path, rowIds));
    },

    setRowExpansion(rowExpansion, path, rowIds) {
      advance(replaceRowExpansion(state, rowExpansion, path, rowIds));
    },

    expandRows(path, rowIds) {
      const collapsed = rowIds.filter((rowId) => !Expansion.isExpanded(state.rowExpansion, rowId));
      if (collapsed.length === 0) return;
      advance(replaceRowExpansion(state, Expansion.expandRows(state.rowExpansion, collapsed), path, collapsed));
    },

    moveCursor(location, placement) {
      advance(moveCursorTo(state, location, placement));
    },

    startFocusRow(rowId, colId, placement) {
      endFocusRow("cancelled");
      const promiseId = state.nextPromiseId;
      replyIds = { promiseId };
      const path = OpenLevels.rootPath(state.openLevels);
      advance(
        storeCursor(
          { ...state, nextPromiseId: promiseId + 1 },
          Cursor.startWaitingMove(state.cursor, { rowId, colId, path, placement, promiseId }),
        ),
      );
    },

    setWaitingMovePath(path) {
      advance(storeCursor(state, Cursor.setWaitingMovePath(state.cursor, path)));
    },

    endFocusRow,

    fetchFirstRows(path) {
      const masterRowId = RowId.masterOf(path);
      // In a grid whose renderer reports its mounted rows, a master row that is out of view has opened no level.
      if (masterRowId !== null && !OpenLevels.isOpen(state.openLevels, path)) {
        advance(reconcileDetailLevelsForRows(state, RowId.levelPath(masterRowId), [], masterRowId));
      }
      advance(storeSync(state, (sync) => DataSync.fetchStale(sync, path)));
    },

    extendRange(to, placement) {
      advance(extendRangeTo(state, to, placement));
    },

    clearRange,

    setRowsSelected(rowIds, areSelected) {
      advance(putRowsSelected(state, rowIds, areSelected));
    },

    selectOnlyRows(rowIds) {
      const kept = new Set(rowIds);
      const others = SelectedRows.everyRowId(state.selectedRows).filter((rowId) => !kept.has(rowId));
      advance(putRowsSelected(state, others, false));
      advance(putRowsSelected(state, rowIds, true));
    },

    setRowSelectionStart(rowId) {
      state = { ...state, rowSelectionStart: rowId };
    },

    openEdit(start, startValue) {
      const editId = state.nextEditId;
      advance(
        storeCursor({ ...state, nextEditId: editId + 1 }, Cursor.openEdit(state.cursor, editId, start, startValue)),
      );
    },

    reportEditValue(report) {
      advance(storeCursor(state, Cursor.reportEditValue(state.cursor, report)));
    },

    endEdit(end) {
      advance(endOpenEdit(state, end));
    },

    dispose() {
      advance(storeSync(state, (sync) => DataSync.dispose(sync)));
      endFocusRow("disposed");
      advance({
        state: {
          ...state,
          life: "disposed",
          openLevels: OpenLevels.closeAll(state.openLevels),
          detailsExpansion: Expansion.setAllRowsExpanded(state.detailsExpansion, null, false),
          rowExpansion: Expansion.setAllRowsExpanded(state.rowExpansion, null, false),
          rowsByLevel: PersistentMap.empty(),
          cursor: Cursor.create(),
          selectedRows: SelectedRows.NONE,
          rowSelectionStart: null,
        },
        changes: [{ kind: "disposed" }],
      });
    },

    recordChange(change) {
      changes.push(change);
    },

    finish() {
      if (changes.some(canUnlistRows)) storeStep(deselectUnlistedRows(state, changes));
      return { state, changes, replyIds };
    },
  };
}

// ============================================================================
// Reads
// ============================================================================

/** Builds the `ExpandedRows` predicate for `path` from `state.rowExpansion` (returning `"every"` when all rows in `path` are expanded). */
export function expandedRowsIn({ rowExpansion }: DraftGridState, path: LevelPath): ExpandedRows {
  if (Expansion.isEveryRowExpanded(rowExpansion, path)) return "every";
  return (rowId) => Expansion.isExpanded(rowExpansion, rowId);
}

/**
 * Returns the `RowKey` in `path` that `ListedRows.replaceNodes` must retain if
 * an arriving fetch omits it: either the cursor's own row or the ancestor row
 * in `path` above the cursor's level. Returns `null` when the cursor is not on
 * or under `path`, or when the cursor's row has no editable cell (for example
 * a group header or a read-only level, where keystrokes cannot write to the
 * next row if the row disappears).
 *
 * Also returns `null` when the fetch is for another query or page than the rows
 * on screen, because the user asked for other rows. A row with an open editor
 * stays all the same, so that no answer closes an editor.
 */
export function rowKeyCursorStaysOn(state: DraftGridState, path: LevelPath): RowKey | null {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return null;
  const rowId = rowIdInLevelAtOrAbove(location.rowId, path);
  if (rowId === undefined || !hasEditableCell(state, location.rowId)) return null;
  const isRowEdited = rowId === location.rowId && Cursor.editOf(state.cursor) !== null;
  return isRowEdited || !isOtherListAsked(state, path) ? RowId.rowKey(rowId) : null;
}

// ============================================================================
// Internal
// ============================================================================

/** Whether `path` asks for another query or page than its loaded rows were fetched with. */
function isOtherListAsked({ rowsByLevel, openLevels }: DraftGridState, path: LevelPath): boolean {
  const rows = rowsByLevel.get(path);
  return (
    rows !== undefined &&
    ListedRows.isOtherListAsked(rows, OpenLevels.queryOf(openLevels, path), OpenLevels.pageOf(openLevels, path))
  );
}

function hasEditableCell(state: DraftGridState, rowId: RowId): boolean {
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, rowId);
  if (!row) return false;
  const canWriteLevel = state.writableLevelNames.includes(LevelPath.levelName(path));
  const isRowBeingSaved = ListedRows.isRowBeingSaved(rows, rowId);
  return OpenLevels.columnsOf(state.openLevels, path).some((column) =>
    isCellEditable(row, column, canWriteLevel, isRowBeingSaved),
  );
}

/**
 * Runs a `DataSync` update (`transitionSync`), stores the returned `DataSync`
 * on `state`, and carries out the follow-up work that `DataSync` cannot do
 * itself.
 *
 * `DataSync` tracks unsaved writes, in-flight requests, and stale levels, and
 * has no access to loaded rows, the cursor, or expansion state. Its
 * `SyncTransition` therefore returns four follow-up lists for `storeSync` to
 * carry out in order:
 * 1. `saved`: confirmed edits, inserts, and removals from the data source to
 *    put into `rowsByLevel`.
 * 2. `renamed`: saved draft rows whose temporary draft ID became a real ID
 *    from the data source, so the cursor and the selection can follow the row to
 *    its new ID.
 * 3. `pendingChanged`: rows whose unsaved-write overlay changed (for example,
 *    a new edit or draft was added, or a saved or cancelled write was removed).
 * 4. `stalePaths`: open levels that need a fetch once they are mounted.
 *
 * Steps 1–3 must run in that order when a commit saves a draft row while the
 * cursor is on it: step 1 puts the saved row into the loaded rows, step 2
 * moves the cursor from the draft ID to the saved row's ID, and step 3 removes
 * the draft row. If step 3 removed the draft first, `replaceRows` would move
 * the cursor to a neighboring row.
 */
function storeSync(state: DraftGridState, transitionSync: (sync: DataSync) => SyncTransition): GridDraftTransition {
  const synced = transitionSync(state.sync);
  // `DataSync` returns the same reference when nothing changed (for example, when the cursor leaves a row that is not a touched draft).
  if (synced.sync === state.sync) return { state, changes: [] };

  // Store the updated `DataSync`, start the `GridChange` log that `finalize` uses to update effects, topics, and notices,
  // and thread both through each follow-up step below via `storeStep`.
  let next: DraftGridState = { ...state, sync: synced.sync };
  const changes = gridChangesOf(state.sync, synced);
  const storeStep = (step: GridDraftTransition) => {
    next = step.state;
    for (const change of step.changes) changes.push(change);
  };

  // The saves of one answer are of one level and, for `masterValues`, of the level above it.
  for (const path of new Set(synced.saved.map((saved) => saved.path))) {
    const savedInLevel = synced.saved.filter((saved) => saved.path === path);
    storeStep(putConfirmedSavesInRows(next, path, savedInLevel));
  }
  for (const renamed of synced.renamed) storeStep(renameRowIfLoaded(next, renamed));
  for (const [path, changedRowKeys] of groupRowKeysByPath(synced.pendingChanged)) {
    storeStep(replacePendingWritesInRows(next, path, changedRowKeys));
  }
  // The other stale levels stay stale until they are mounted, which `reconcileLevelsAfterExpansion` sees to.
  for (const path of synced.stalePaths) {
    if (isLevelMounted(next, path)) storeStep(storeSync(next, (sync) => DataSync.fetchStale(sync, path)));
  }

  return { state: next, changes };
}

/** Converts a `SyncTransition`'s changes into `GridChange` entries for `finalize`, adding `{ kind: "writes" }` when `DataSync.writes` changed. */
function gridChangesOf(before: DataSync, synced: SyncTransition): GridChange[] {
  const changes = synced.changes.map((change): GridChange => ({ kind: "sync", change }));
  // `DataSync` does not emit a `SyncChange` when its writes change, so `finalize` relies on this entry to invalidate the `grid` and `failedWrites` topics.
  if (!DataSync.hasSameWrites(before, synced.sync)) changes.push({ kind: "writes" });
  return changes;
}

/**
 * Puts the confirmed saves of `path` into the level's loaded rows as one update
 * (no fetch follows a confirmed save) and then reconciles detail levels, once,
 * when rows are inserted or removed.
 */
function putConfirmedSavesInRows(state: DraftGridState, path: LevelPath, saved: readonly Saved[]): GridDraftTransition {
  const { rows, change } = ListedRows.putSaved(rowsAt(state, path), saved, expandedRowsIn(state, path));
  if (change === null) return { state, changes: [] };

  const replaced = replaceRows(state, path, rows, change);
  const rowIdsInsertedOrRemoved = saved.flatMap((each) => {
    if (each.kind === "values") return [];
    return [RowId.createForEntity(path, each.kind === "insert" ? each.node.rowKey : each.rowKey)];
  });
  if (rowIdsInsertedOrRemoved.length === 0) return replaced;

  // An inserted row can start with its details expanded, so its detail levels open.
  // A removed row's detail levels close, and if it was a collapsed parent, any expanded detail levels under the revealed rows open and any stale ones start fetching.
  const reconciled = reconcileLevelsAfterRowsMoved(state, replaced.state, path, rowIdsInsertedOrRemoved);
  return { state: reconciled.state, changes: [...replaced.changes, ...reconciled.changes] };
}

/**
 * If the cursor is on a saved draft row, or the row is selected, moves the cursor
 * and the selection to the saved row's new ID from the data source.
 */
function renameRowIfLoaded(state: DraftGridState, { path, rowIdBefore, rowIdAfter }: RowRenamed): GridDraftTransition {
  // `byId` checks hidden loaded rows as well, so the cursor still moves onto a saved row hidden under a collapsed parent and `replacePendingWritesInRows` expands that parent.
  // If the data source's filter omitted the saved row, the cursor stays on the draft and moves to the nearest row when the draft is removed.
  const isSavedRowLoaded = ListedRows.byId(rowsAt(state, path), rowIdAfter) !== undefined;
  if (!isSavedRowLoaded) return { state, changes: [] };
  const renamed = storeCursor(state, Cursor.renameRow(state.cursor, rowIdBefore, rowIdAfter));
  if (!SelectedRows.isSelected(state.selectedRows, rowIdBefore)) return renamed;
  const deselected = putRowsSelected(renamed.state, [rowIdBefore], false);
  const selected = putRowsSelected(deselected.state, [rowIdAfter], true);
  return { state: selected.state, changes: [...renamed.changes, ...deselected.changes, ...selected.changes] };
}

/** Selects or deselects those of `rowIds` that are not so already. */
function putRowsSelected(state: DraftGridState, rowIds: readonly RowId[], areSelected: boolean): GridDraftTransition {
  const changed = rowIds.filter((rowId) => SelectedRows.isSelected(state.selectedRows, rowId) !== areSelected);
  if (changed.length === 0) return { state, changes: [] };
  const selectedRows = SelectedRows.setRowsSelected(state.selectedRows, changed, areSelected);
  return { state: { ...state, selectedRows }, changes: [{ kind: "rowsSelected", rowIds: changed }] };
}

/** Whether `change` may have taken a row off its list or hidden its level. A new value in a cell never does. */
function canUnlistRows(change: GridChange): boolean {
  return (
    change.kind === "detailsExpansion" ||
    change.kind === "levels" ||
    (change.kind === "rows" && change.change.kind === "sequence")
  );
}

/**
 * Deselects each row that `changes`, those of the whole transition, took off its
 * list or whose level they hid. A row that is scrolled out of view, and so not
 * mounted, stays selected.
 *
 * Asks once for each level that has selected rows whether it is shown, and goes
 * through its selected rows only when it lists its rows anew. So a level that
 * opens, as many do in one scroll, costs nothing for the rows selected in another.
 */
function deselectUnlistedRows(state: DraftGridState, changes: readonly GridChange[]): GridDraftTransition {
  const paths = SelectedRows.paths(state.selectedRows);
  if (paths.length === 0) return { state, changes: [] };

  const relistedPaths = relistedPathsOf(changes);
  const unlisted = paths.flatMap((path) => {
    const isShown = isLevelShown(state, path);
    if (isShown && !relistedPaths.has(path)) return [];
    const rowIds = SelectedRows.rowIdsIn(state.selectedRows, path);
    if (!isShown) return rowIds;
    const rows = rowsAt(state, path);
    return rowIds.filter((rowId) => ListedRows.positionOf(rows, rowId) < 0);
  });
  const deselected = putRowsSelected(state, unlisted, false);
  if (!paths.some((path) => relistedPaths.has(path))) return deselected;
  return { state: deselected.state, changes: [...deselected.changes, { kind: "selectedRowsReordered" }] };
}

/** The levels that list other rows after `changes`, or the same rows in another order. */
function relistedPathsOf(changes: readonly GridChange[]): ReadonlySet<LevelPath> {
  return new Set(
    changes.flatMap((each) => (each.kind === "rows" && each.change.kind === "sequence" ? [each.path] : [])),
  );
}

/**
 * Updates the pending writes overlaid on `path`'s loaded rows. Because drafts
 * are pending writes, a newly added draft is listed here and a saved or
 * cancelled draft is removed here.
 */
function replacePendingWritesInRows(
  state: DraftGridState,
  path: LevelPath,
  changedRowKeys: ReadonlySet<RowKey>,
): GridDraftTransition {
  const pending = DataSync.pendingAt(state.sync, path);
  const { rows, change } = ListedRows.replacePending(rowsAt(state, path), pending, changedRowKeys);
  if (change === null) return { state, changes: [] };

  const replaced = replaceRows(state, path, rows, change);
  if (replaced.state.rowExpansion === state.rowExpansion) return replaced;

  // If a fetch had already placed a saved row under a collapsed row, `replaceRows` expanded that row to keep the
  // cursor listed, so any expanded detail levels under the revealed rows open and any stale ones start fetching.
  const reconciled = reconcileLevelsAfterExpansion(state, replaced.state, path, "all");
  return { state: reconciled.state, changes: [...replaced.changes, ...reconciled.changes] };
}

/** Returns the `ListedRows` of an open level (every level named in a `SyncTransition` is open, so `rowsByLevel` has an entry for it). */
function rowsAt(state: DraftGridState, path: LevelPath): ListedRows {
  const rows = state.rowsByLevel.get(path);
  if (rows === undefined) throw new Error(`Expected open level to have rows: ${LevelPath.serialize(path)}`);
  return rows;
}

/** Groups `pendingChanged` entries by level path into the set of changed `RowKey`s for each level. */
function groupRowKeysByPath(pendingChanged: readonly PendingChange[]): ReadonlyMap<LevelPath, ReadonlySet<RowKey>> {
  const byPath = new Map<LevelPath, Set<RowKey>>();
  for (const { path, rowKey } of pendingChanged) {
    let keys = byPath.get(path);
    if (!keys) byPath.set(path, (keys = new Set()));
    keys.add(rowKey);
  }
  return byPath;
}

/**
 * Reconciles the detail levels under `rowIds` (or `"all"` rows) of `path`
 * against the level's current rows and expansion state.
 *
 * Delegates open/close decisions to `OpenLevels.followRows`, then initializes
 * `rowsByLevel` and `sync` for newly opened levels and removes those entries
 * for closed levels. Collapsed rows keep their already-open detail levels open
 * in a hidden state. If `askedRowId` is set, detail levels under `askedRowId`
 * open even when `path` is hidden.
 */
function reconcileDetailLevelsForRows(
  state: DraftGridState,
  path: LevelPath,
  rowIds: SomeRows<RowId>,
  askedRowId: RowId | null = null,
): GridDraftTransition {
  const rows = state.rowsByLevel.get(path);
  if (!rows) return { state, changes: [] };
  const { openLevels, changes: levelChanges } = OpenLevels.followRows(
    state.openLevels,
    path,
    rowQuestionsOf(state, path, rows),
    rowIds,
    askedRowId,
  );
  if (openLevels === state.openLevels) return { state, changes: [] };
  const updated = updateRowsAndSyncForLevelChanges({ ...state, openLevels }, levelChanges);
  return {
    state: updated.state,
    changes: [
      ...levelChanges.map((change): GridChange => ({ kind: "levels", path: change.path, change })),
      ...updated.changes,
    ],
  };
}

/**
 * Starts an immediate fetch for `path` tracked by `promiseId`. If `path` is
 * not open yet, opens it first along with the other sibling detail levels
 * under its master row (the caller must validate the master row first).
 */
function openAndRefetch(state: DraftGridState, path: LevelPath, promiseId: PromiseId): GridDraftTransition {
  const masterRowId = RowId.masterOf(path);
  const isOpening = masterRowId !== null && !OpenLevels.isOpen(state.openLevels, path);
  const opened = isOpening
    ? reconcileDetailLevelsForRows(state, RowId.levelPath(masterRowId), [], masterRowId)
    : { state, changes: [] };
  const refetched = storeSync(opened.state, (sync) => DataSync.refetchImmediate(sync, path, promiseId));
  return { state: refetched.state, changes: [...opened.changes, ...refetched.changes] };
}

/**
 * Builds the `RowQuestions` callbacks that `OpenLevels.followRows` uses to
 * inspect `rows` and `detailsExpansion` at `path`. Rows that are hidden or not
 * mounted keep their already-open detail levels and do not open new ones. In a
 * grid whose renderer reports its mounted rows, `"all"` costs those rows and not
 * the level's.
 */
function rowQuestionsOf(state: DraftGridState, path: LevelPath, rows: ListedRows): RowQuestions {
  return {
    mountedAndExpandedAmong(rowIds) {
      if (!isLevelMounted(state, path)) return [];
      const mountedRows = OpenLevels.mountedRowsOf(state.openLevels, path);
      if (rowIds === "all" && mountedRows !== "all") return expandedAmong(state, rowIdsAt(rows, mountedRows));
      const candidates =
        rowIds === "all" ? Expansion.candidates(state.detailsExpansion, path, ListedRows.count(rows)) : rowIds;
      const expanded = expandedAmong(state, ListedRows.idsAmong(rows, candidates));
      return mountedRows === "all" ? expanded : expanded.filter((rowId) => isRowMounted(state, rowId));
    },
    canExpandDetails(rowId) {
      const row = ListedRows.byId(rows, rowId);
      return row !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, row);
    },
  };
}

/**
 * Updates `rowsByLevel` and `sync` for levels that opened or closed in
 * `OpenLevels`:
 * - Opened level: see `openRowsAndSync`.
 * - Closed level: closes the level in `sync` and deletes its `rowsByLevel`
 *   entry.
 *
 * Returns only `sync` changes from closed levels because `"opened"` level
 * changes already trigger effect recomputation and topic invalidation for the
 * new level in `finalize`.
 */
function updateRowsAndSyncForLevelChanges(
  state: DraftGridState,
  levelChanges: readonly LevelsChange[],
): GridDraftTransition {
  let next = state;
  const changes: GridChange[] = [];
  for (const { kind, path } of levelChanges) {
    if (kind === "opened") {
      // Its sync changes are skipped because `finalize` already computes the fetch effect from the `"opened"` level change.
      next = openRowsAndSync(next, path);
    }
    if (kind === "closed") {
      const closed = storeSync(next, (sync) => DataSync.close(sync, path));
      next = { ...closed.state, rowsByLevel: closed.state.rowsByLevel.delete(path) };
      for (const change of closed.changes) changes.push(change);
    }
  }
  return { state: next, changes };
}

/**
 * Initializes `ListedRows` for a newly opened `path` (carrying over existing
 * pending writes from `sync` and assigning an initial entry row key when the
 * level accepts new rows), then opens `path` in `sync` (which starts a fetch
 * if `path` is mounted).
 */
function openRowsAndSync(state: DraftGridState, path: LevelPath): DraftGridState {
  const hasEntryRow =
    OpenLevels.canCreateDrafts(state.openLevels, path) && state.writableLevelNames.includes(LevelPath.levelName(path));
  const pending = DataSync.pendingAt(state.sync, path);
  const rows = ListedRows.create(path, pending, hasEntryRow ? createDraftKey(state.nextDraftNumber) : null);
  const opened = {
    ...state,
    rowsByLevel: state.rowsByLevel.set(path, rows),
    nextDraftNumber: state.nextDraftNumber + (hasEntryRow ? 1 : 0),
  };
  return storeSync(opened, (sync) => DataSync.open(sync, path)).state;
}

/**
 * Single pathway for writing cell edits into `DataSync`. If any edit targets
 * `path`'s entry row, promotes that entry row to a draft under the same key
 * (so a cursor on it stays on the same `RowId`) and adds a fresh entry row
 * below it under the next draft key in one step.
 */
function writeCellsIn(state: DraftGridState, path: LevelPath, cells: readonly CellEdit[]): GridDraftTransition {
  const rows = state.rowsByLevel.get(path);
  const entryRowKey = rows ? ListedRows.entryRowKey(rows) : null;
  const isEntryRowWritten = entryRowKey !== null && cells.some(({ rowKey }) => rowKey === entryRowKey);
  if (!isEntryRowWritten) return storeSync(state, (sync) => DataSync.writeCells(sync, path, cells));

  const added = storeSync(state, (sync) => DataSync.addDraft(sync, path, { rowKey: entryRowKey, values: {} }));
  const written = storeSync(added.state, (sync) => DataSync.writeCells(sync, path, cells));
  const draftNumber = written.state.nextDraftNumber;
  const listed = ListedRows.setEntryRowKey(written.state.rowsByLevel.get(path)!, createDraftKey(draftNumber));
  const changes = [...added.changes, ...written.changes];
  if (listed.change) changes.push({ kind: "rows", path, change: listed.change });
  return {
    state: {
      ...written.state,
      rowsByLevel: written.state.rowsByLevel.set(path, listed.rows),
      nextDraftNumber: draftNumber + 1,
    },
    changes,
  };
}

/**
 * Relocates the cursor if `rows` invalidates its location, expands any
 * collapsed ancestor in `rows` that would hide the cursor, and stores `rows`
 * for `path`. If relocating the cursor committed an open edit or submitted a
 * touched draft, overlays that new pending write onto `rows` (which was built
 * before relocation). Ends a range that began at a row `rows` does not list.
 *
 * An answer for another page takes the cursor off `path`'s entry row, but never
 * while an edit is open on it (`rowKeyCursorStaysOn`). So the relocation never
 * commits a value into the entry row, and `replacePending` never needs to assign
 * a new entry row key here.
 */
function replaceRows(
  state: DraftGridState,
  path: LevelPath,
  rows: ListedRows,
  change: RowsChange,
): GridDraftTransition {
  const relocated = relocateCursorBeforeRowUpdate(state, path, rows);
  const { sync } = relocated.state;
  const location = Cursor.locationOf(state.cursor);
  const rowsAfterRelocation =
    sync === state.sync || location.at === "none"
      ? rows
      : ListedRows.replacePending(rows, DataSync.pendingAt(sync, path), new Set([RowId.rowKey(location.rowId)])).rows;
  const expanded = expandRowsHidingCursor(relocated.state, path, rowsAfterRelocation);
  const { rowsByLevel } = expanded.state;
  const ranged = clearRangeFromUnlistedRow({ ...expanded.state, rowsByLevel: rowsByLevel.set(path, expanded.rows) });
  return {
    state: ranged.state,
    changes: [...relocated.changes, ...expanded.changes, { kind: "rows", path, change }, ...ranged.changes],
  };
}

/** Ends the range when the row it began at is no longer listed, because a range with one end covers no cells. */
function clearRangeFromUnlistedRow(state: DraftGridState): GridDraftTransition {
  const rangeStart = Cursor.rangeStartOf(state.cursor);
  if (rangeStart === null) return { state, changes: [] };
  const rows = state.rowsByLevel.get(RowId.levelPath(rangeStart.rowId));
  if (rows && ListedRows.positionOf(rows, rangeStart.rowId) >= 0) return { state, changes: [] };
  return storeCursor(state, Cursor.clearRange(state.cursor));
}

/**
 * Expands any collapsed ancestor in `rows` that hides the cursor's row (or the
 * ancestor row in `path` above the cursor) and relists `rows`. Used when a
 * fetch or save moves the cursor's row under a collapsed group or parent (for
 * example after the user edits a grouped column), rather than jumping the
 * cursor out of the row.
 */
function expandRowsHidingCursor(
  state: DraftGridState,
  path: LevelPath,
  rows: ListedRows,
): GridDraftTransition & { readonly rows: ListedRows } {
  const location = Cursor.locationOf(state.cursor);
  const rowId = location.at === "none" ? undefined : rowIdInLevelAtOrAbove(location.rowId, path);
  if (rowId === undefined || !ListedRows.isHidden(rows, rowId)) return { state, changes: [], rows };
  const rowIds = ListedRows.rowIdsAbove(rows, rowId).filter(
    (above) => !Expansion.isExpanded(state.rowExpansion, above),
  );
  const next = { ...state, rowExpansion: Expansion.expandRows(state.rowExpansion, rowIds) };
  return {
    state: next,
    changes: [{ kind: "rowExpansion", path, rowIds }],
    rows: ListedRows.relist(rows, expandedRowsIn(next, path)).rows,
  };
}

/** Relocates the cursor if any ancestor row was collapsed, stores `detailsExpansion`, and reconciles descendant levels and fetches. */
function replaceDetailsExpansion(
  state: DraftGridState,
  detailsExpansion: Expansion,
  path: LevelPath | null,
  rowIds: SomeRows<RowId>,
): GridDraftTransition {
  const relocated = relocateCursorFromCollapsedDetails(state, detailsExpansion);
  const reconciled = reconcileLevelsAfterExpansion(state, { ...relocated.state, detailsExpansion }, path, rowIds);
  return {
    state: reconciled.state,
    changes: [...relocated.changes, { kind: "detailsExpansion", path, rowIds }, ...reconciled.changes],
  };
}

/** Relocates the cursor if collapsing hides its row, stores `rowExpansion`, relists affected levels, ends a range whose first row is hidden, and reconciles detail levels under newly shown rows. */
function replaceRowExpansion(
  state: DraftGridState,
  rowExpansion: Expansion,
  path: LevelPath | null,
  rowIds: SomeRows<RowId>,
): GridDraftTransition {
  const relocated = relocateCursorFromCollapsedRows(state, rowExpansion);
  let next: DraftGridState = { ...relocated.state, rowExpansion };
  const changes: GridChange[] = [...relocated.changes, { kind: "rowExpansion", path, rowIds }];
  const isEveryRowMounted = OpenLevels.isEveryRowMounted(next.openLevels);
  const relistedPaths: LevelPath[] = [];
  let listedAgain: SomeRows<RowId> | null = null;
  for (const each of path === null ? OpenLevels.paths(next.openLevels) : [path]) {
    const rowsBefore = next.rowsByLevel.get(each);
    if (rowsBefore === undefined) continue;
    const { rows, change } = ListedRows.relist(rowsBefore, expandedRowsIn(next, each));
    if (change === null) continue;
    next = { ...next, rowsByLevel: next.rowsByLevel.set(each, rows) };
    changes.push({ kind: "rows", path: each, change });
    relistedPaths.push(each);
    const addedCount = ListedRows.count(rows) - ListedRows.count(rowsBefore);
    if (addedCount === 0 || !isEveryRowMounted) continue;
    listedAgain = rowIds === "all" ? "all" : rowIdsBelow(rows, rowIds, addedCount);
  }
  const ranged = clearRangeFromUnlistedRow(next);
  next = ranged.state;
  changes.push(...ranged.changes);
  // Rows move into and out of the mounted positions, also below a row that collapses.
  if (!isEveryRowMounted) {
    for (const each of relistedPaths) {
      const opened = reconcileLevelsAfterExpansion(state, next, each, mountedRowIdsIn(next, each));
      next = opened.state;
      for (const change of opened.changes) changes.push(change);
    }
    return { state: next, changes };
  }
  // Collapsing only hides rows, and detail levels under hidden rows stay open as they are.
  if (listedAgain === null) return { state: next, changes };
  const reconciled = reconcileLevelsAfterExpansion(state, next, path, listedAgain);
  for (const change of reconciled.changes) changes.push(change);
  return { state: reconciled.state, changes };
}

/**
 * Returns the listed `RowId`s that are among the `rowCount` rows below any of
 * `rowIds`, each once and in listed order. When `rowIds` were expanded together
 * and that listed `rowCount` rows, those are all among them. A row that is itself
 * hidden listed none.
 */
function rowIdsBelow(rows: ListedRows, rowIds: readonly RowId[], rowCount: number): readonly RowId[] {
  const positions = rowIds.map((rowId) => ListedRows.positionOf(rows, rowId)).filter((position) => position >= 0);
  const below: RowId[] = [];
  let end = 0;
  // The rows below one of them can be below the next one too, so each stretch starts where the last one ended.
  for (const position of positions.sort((a, b) => a - b)) {
    const from = Math.max(position + 1, end);
    end = position + 1 + rowCount;
    for (const rowId of rowIdsAt(rows, { from, to: end })) below.push(rowId);
  }
  return below;
}

/** Returns the listed `RowId`s at the positions of `range`, in listed order. */
function rowIdsAt(rows: ListedRows, { from, to }: MountedRange): readonly RowId[] {
  return ListedRows.referencesBetween(ListedRows.sequence(rows), from, to).map(({ id }) => id);
}

/** Returns those of `rowIds` whose details are expanded in `state.detailsExpansion`. */
function expandedAmong({ detailsExpansion }: DraftGridState, rowIds: readonly RowId[]): readonly RowId[] {
  return rowIds.filter((rowId) => Expansion.isExpanded(detailsExpansion, rowId));
}

/** Returns the `RowId`s now at the mounted positions of the open level at `path`, in a grid whose renderer reports them. */
function mountedRowIdsIn(state: DraftGridState, path: LevelPath): readonly RowId[] {
  const mountedRows = OpenLevels.mountedRowsOf(state.openLevels, path);
  return mountedRows === "all" ? [] : rowIdsAt(rowsAt(state, path), mountedRows);
}

/**
 * Returns the `RowId`s that `rows` lists at the positions of `range` outside
 * `other`. Costs those rows, not the length of `rows`.
 */
function rowIdsOnlyIn(rows: ListedRows, range: MountedRange, other: MountedRange): readonly RowId[] {
  return [
    ...rowIdsAt(rows, { from: range.from, to: Math.min(range.to, other.from) }),
    ...rowIdsAt(rows, { from: Math.max(range.from, other.to), to: range.to }),
  ];
}

/**
 * Returns the open detail levels under the expanded rows of `rowIds`, and under
 * the mounted and expanded rows of those levels at any depth, parents before
 * children. While `rowIds` are mounted these are the levels that are mounted with
 * them, so the walk passes over what was kept for rows that were scrolled past.
 */
function mountedLevelsUnder(state: DraftGridState, rowIds: readonly RowId[]): readonly LevelPath[] {
  return expandedAmong(state, rowIds)
    .flatMap((rowId) => OpenLevels.detailsOf(state.openLevels, rowId))
    .flatMap((path) => [path, ...mountedLevelsUnder(state, mountedRowIdsIn(state, path))]);
}

/**
 * Stores the reported `mountedRows` of the level at `path`, and brings the
 * detail levels of the rows that left and came into line. A level under a row
 * that is not mounted itself has no mounted level under it, before or after.
 *
 * Only a report cancels fetches. A server answers a few requests at a time, so
 * after a fling the rows where the user stops would wait behind those of every
 * row that was scrolled past. A fetch under a collapsed row finishes, as in any
 * grid (`docs/data-sources.md`), also if the row is scrolled past later. So does
 * one whose row a sort, or a change of the listed rows, moves away from the
 * mounted positions: the next report is by position too, so none gives it up, and
 * nobody would notice.
 */
function replaceMountedRows(state: DraftGridState, path: LevelPath, mountedRows: MountedRange): GridDraftTransition {
  const mountedBefore = OpenLevels.mountedRowsOf(state.openLevels, path);
  let next: DraftGridState = {
    ...state,
    openLevels: OpenLevels.setMountedRows(state.openLevels, path, mountedRows),
  };
  if (mountedBefore === "all" || !isLevelMounted(state, path)) return { state: next, changes: [] };

  const rows = rowsAt(state, path);
  const changes: GridChange[] = [];
  for (const each of mountedLevelsUnder(state, rowIdsOnlyIn(rows, mountedBefore, mountedRows))) {
    const cancelled = storeSync(next, (sync) => DataSync.cancelFetch(sync, each));
    next = cancelled.state;
    for (const change of cancelled.changes) changes.push(change);
  }
  const opened = reconcileLevelsAfterExpansion(state, next, path, rowIdsOnlyIn(rows, mountedRows, mountedBefore));
  return { state: opened.state, changes: [...changes, ...opened.changes] };
}

/**
 * Reconciles detail levels under `rowIds` of `path` after a sequence change.
 * When `path` has hidden rows before or after the update, runs
 * `reconcileLevelsAfterExpansion` so stale detail levels under rows that moved
 * out from under a collapsed parent also start fetching.
 *
 * In a grid whose renderer reports its mounted rows, `rowIds` are followed, and
 * then the rows now at the mounted positions.
 */
function reconcileLevelsAfterRowsMoved(
  before: DraftGridState,
  after: DraftGridState,
  path: LevelPath,
  rowIds: SomeRows<RowId>,
): GridDraftTransition {
  if (!OpenLevels.isEveryRowMounted(after.openLevels)) {
    const followed = reconcileDetailLevelsForRows(after, path, rowIds);
    const opened = reconcileLevelsAfterExpansion(before, followed.state, path, mountedRowIdsIn(followed.state, path));
    return { state: opened.state, changes: [...followed.changes, ...opened.changes] };
  }
  const hasHiddenRows = [before, after].some((each) => {
    const rows = each.rowsByLevel.get(path);
    return rows !== undefined && ListedRows.hasHiddenRows(rows);
  });
  return hasHiddenRows
    ? reconcileLevelsAfterExpansion(before, after, path, "all")
    : reconcileDetailLevelsForRows(after, path, rowIds);
}

/**
 * Opens detail levels and starts fetches under `rowIds` of `path` (or across
 * every level when `path` is `null`) after one of these:
 * - `detailsExpansion` changed for `rowIds`.
 * - `rowIds` came to the mounted positions, by a report or because rows moved.
 * - `rowIds` were listed that a collapsed row hid.
 *
 * `before` is the state prior to the change, and `after` already stores the new
 * expansion, rows and mounted positions and any cursor relocation. None of these
 * takes a loaded row away, so no level has to close here.
 *
 * First opens detail levels for newly expanded rows in `path` (if `path` is
 * mounted), then walks already-open descendant levels under the changed rows:
 * - Level that is not mounted (an ancestor is collapsed, hidden or not mounted):
 *   left unchanged, so any in-flight fetch finishes and loaded rows remain cached.
 * - Mounted level (all ancestors are expanded, listed and mounted): starts a fetch
 *   if stale, and reconciles its rows' detail levels if the level was previously
 *   not mounted, or its own expansion settings or listed rows changed.
 *
 * Descendant levels that were already mounted with unchanged expansion settings
 * and rows skip row reconciliation because their detail levels are already open.
 *
 * In a grid that mounts every row this visits each open level under `rowIds`. In
 * a grid whose renderer reports its mounted rows it visits only mounted rows and
 * the levels under them, because the levels of rows that were scrolled past stay
 * open and their number has no limit.
 */
function reconcileLevelsAfterExpansion(
  before: DraftGridState,
  after: DraftGridState,
  path: LevelPath | null,
  rowIds: SomeRows<RowId>,
): GridDraftTransition {
  const isMountedAsBefore = (each: LevelPath) =>
    isLevelMounted(before, each) &&
    Expansion.isAlikeForList(before.detailsExpansion, after.detailsExpansion, each) &&
    hasSameSequence(before.rowsByLevel.get(each), after.rowsByLevel.get(each));

  let next = after;
  const changes: GridChange[] = [];
  const storeStep = (step: GridDraftTransition) => {
    next = step.state;
    for (const change of step.changes) changes.push(change);
  };
  // When `path` is `null`, starting from the root covers all rows of the root and every open descendant level.
  const changedPath = path ?? OpenLevels.rootPath(after.openLevels);
  const isEveryRowMounted = OpenLevels.isEveryRowMounted(next.openLevels);
  const rowsToFollow = (each: LevelPath) => (isEveryRowMounted ? "all" : mountedRowIdsIn(next, each));
  storeStep(reconcileDetailLevelsForRows(next, changedPath, rowIds === "all" ? rowsToFollow(changedPath) : rowIds));
  const openUnder = isEveryRowMounted
    ? OpenLevels.under(next.openLevels, changedPath, rowIds)
    : mountedLevelsUnder(next, rowIds === "all" ? mountedRowIdsIn(next, changedPath) : rowIds);
  // Levels opened during this loop are skipped because their initial fetch already started and they have no loaded rows yet.
  for (const each of openUnder) {
    if (!isLevelMounted(next, each)) continue;
    storeStep(storeSync(next, (sync) => DataSync.fetchStale(sync, each)));
    if (!isMountedAsBefore(each)) storeStep(reconcileDetailLevelsForRows(next, each, rowsToFollow(each)));
  }
  return { state: next, changes };
}

/** Returns `true` when `before` and `after` have the same `RowSequence` reference. */
function hasSameSequence(before: ListedRows | undefined, after: ListedRows | undefined): boolean {
  return (before && ListedRows.sequence(before)) === (after && ListedRows.sequence(after));
}

/** Placement for automatic cursor relocations, keeping keyboard focus and scroll position unchanged. */
const KEEP_FOCUS_AND_SCROLL: Placement = { focus: "keep", scroll: "keep" };

/**
 * If `detailsExpansion` collapses any ancestor row above the cursor, moves the
 * cursor up to the outermost collapsed ancestor (which stays in a shown level).
 * Returns no change if the cursor is unset or no ancestor was collapsed.
 */
function relocateCursorFromCollapsedDetails(state: DraftGridState, detailsExpansion: Expansion): GridDraftTransition {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return { state, changes: [] };
  let outermostCollapsed: RowId | undefined;
  for (
    let masterRowId = RowId.masterOf(RowId.levelPath(location.rowId));
    masterRowId !== null;
    masterRowId = RowId.masterOf(RowId.levelPath(masterRowId))
  ) {
    if (!Expansion.isExpanded(detailsExpansion, masterRowId)) outermostCollapsed = masterRowId;
  }
  return outermostCollapsed === undefined
    ? { state, changes: [] }
    : relocateCursorTo(state, cursorLocationOnRow(state, outermostCollapsed));
}

/**
 * If `rowExpansion` collapses an ancestor row hiding the cursor's row (or
 * hiding an ancestor master row on the way to the root), moves the cursor to
 * the outermost collapsed row. Draft and entry rows have no outline ancestors
 * and are unaffected in their own level.
 */
function relocateCursorFromCollapsedRows(state: DraftGridState, rowExpansion: Expansion): GridDraftTransition {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return { state, changes: [] };
  let outermostCollapsed: RowId | undefined;
  for (let rowId: RowId | null = location.rowId; rowId !== null; rowId = RowId.masterOf(RowId.levelPath(rowId))) {
    const path = RowId.levelPath(rowId);
    const rows = state.rowsByLevel.get(path);
    if (rows === undefined || Expansion.isEveryRowExpanded(rowExpansion, path)) continue;
    for (const above of ListedRows.rowIdsAbove(rows, rowId))
      if (!Expansion.isExpanded(rowExpansion, above)) outermostCollapsed = above;
  }
  return outermostCollapsed === undefined
    ? { state, changes: [] }
    : relocateCursorTo(state, cursorLocationOnRow(state, outermostCollapsed));
}

/**
 * Relocates the cursor before `rowsAfter` replaces the rows of `path`, as
 * `findCursorRelocation` says. It runs before the rows are replaced because an
 * open edit is committed with the values of its row, which `rowsAfter` may no
 * longer have.
 */
function relocateCursorBeforeRowUpdate(
  state: DraftGridState,
  path: LevelPath,
  rowsAfter: ListedRows,
): GridDraftTransition {
  const relocation = findCursorRelocation(state, path, rowsAfter);
  switch (relocation.kind) {
    case "stay":
      return { state, changes: [] };
    case "endEdit":
      return endOpenEdit(state, COMMIT);
    case "moveTo":
      return relocateCursorTo(state, relocation.location);
  }
}

/** What the cursor has to do when the rows of a level are replaced, as `findCursorRelocation` decides it. */
type CursorRelocation =
  /** The update leaves the cursor's row, and every master row above it, as the cursor needs them. */
  | { readonly kind: "stay" }
  /** The cursor's row is still there but its cell can no longer be edited, so the cursor stays and its open edit is committed. */
  | { readonly kind: "endEdit" }
  /** The cursor's row, or a master row above it, is gone or can no longer hold the cursor. Any open edit is committed first. */
  | { readonly kind: "moveTo"; readonly location: CursorLocation };

const STAY: CursorRelocation = { kind: "stay" };

/**
 * Decides what the cursor has to do when `rowsAfter` replaces the rows of
 * `path`. Changes nothing: `relocateCursorBeforeRowUpdate` carries the answer
 * out.
 *
 * The update matters to the cursor only through one row of `path`: the
 * cursor's own row, or the master row in `path` that the cursor is under.
 * - That row is the cursor's own, and is removed or can no longer hold the
 *   cursor: moves to the nearest remaining row in `path` (searching in loaded
 *   order so removing a collapsed parent moves to its first child, and stepping
 *   up to any collapsed row hiding that target in `rowsAfter`), keeping the
 *   current column, or moves up to `path`'s master row (or `"none"` at root).
 * - That row is a master row above the cursor, and is removed or can no longer
 *   expand details: moves onto it if it still exists and can hold the cursor,
 *   otherwise to the nearest remaining row in `path` or up to `path`'s master
 *   row.
 * - That row is the cursor's own, and remains, but `isCellEditable` no longer
 *   allows its edited cell: the cursor stays, and the open edit ends.
 *
 * When `rowsAfter` are of another query or page, no row is near the one that
 * went, so the cursor moves to an end of the rows instead (`rowIdInPlaceOf`).
 */
function findCursorRelocation(state: DraftGridState, path: LevelPath, rowsAfter: ListedRows): CursorRelocation {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return STAY;
  const affectedRowId = rowIdInLevelAtOrAbove(location.rowId, path);
  const rowsBefore = state.rowsByLevel.get(path);
  if (affectedRowId === undefined || rowsBefore === undefined) return STAY;
  const isOwnRow = affectedRowId === location.rowId;

  // The row is still there. The cursor stays unless the row lost what the cursor needs of it.
  const rowAfter = ListedRows.byId(rowsAfter, affectedRowId);
  if (isOwnRow && rowAfter !== undefined && canHoldCursor(rowAfter.kind, location.at)) {
    if (location.at !== "cell" || Cursor.editOf(state.cursor) === null) return STAY;
    const column = OpenLevels.columnOf(state.openLevels, path, location.colId);
    const canWriteLevel = state.writableLevelNames.includes(LevelPath.levelName(path));
    const isRowBeingSaved = ListedRows.isRowBeingSaved(rowsAfter, affectedRowId);
    const canStillEdit = column !== undefined && isCellEditable(rowAfter, column, canWriteLevel, isRowBeingSaved);
    return canStillEdit ? STAY : { kind: "endEdit" };
  }
  if (!isOwnRow && rowAfter !== undefined) {
    if (OpenLevels.canExpandDetails(state.openLevels, path, rowAfter)) return STAY;
    if (canHoldCursor(rowAfter.kind, location.at)) {
      return { kind: "moveTo", location: cursorLocationOnRow(state, affectedRowId) };
    }
  }

  // The row is gone, or cannot hold the cursor. The cursor moves to another row of `path`.
  const rowId = rowIdInPlaceOf(affectedRowId, rowsBefore, rowsAfter, location.at);
  if (rowId !== undefined) {
    // Moving within the cursor's own level keeps the current column, while moving to an ancestor level uses that level's remembered column.
    if (!isOwnRow) return { kind: "moveTo", location: cursorLocationOnRow(state, rowId) };
    return { kind: "moveTo", location: location.at === "row" ? { at: "row", rowId } : { ...location, rowId } };
  }

  // No row of `path` remains for the cursor, so it goes to the row that `path` is under.
  const masterRowId = RowId.masterOf(path);
  if (masterRowId === null) return { kind: "moveTo", location: { at: "none" } };
  return { kind: "moveTo", location: cursorLocationOnRow(state, masterRowId) };
}

/**
 * The row of `rowsAfter` that the cursor goes to when they replace `rowsBefore`
 * and `removedRowId` is gone, or undefined when none can hold the cursor: the
 * nearest remaining row while the query and the page are the same, the last row
 * after a turn to an earlier page, and otherwise the first.
 */
function rowIdInPlaceOf(
  removedRowId: RowId,
  rowsBefore: ListedRows,
  rowsAfter: ListedRows,
  at: "row" | "cell",
): RowId | undefined {
  // Rows without a page are the whole list, which counts as page 1.
  const pageStep = (ListedRows.page(rowsAfter)?.number ?? 1) - (ListedRows.page(rowsBefore)?.number ?? 1);
  if (hasSameQuery(rowsBefore, rowsAfter)) {
    if (pageStep === 0) return nearestRemainingRowId(removedRowId, rowsBefore, rowsAfter, at);
    if (pageStep < 0) return ListedRows.nearestCursorRowId(rowsAfter, ListedRows.count(rowsAfter) - 1, "up", at);
  }
  return ListedRows.nearestCursorRowId(rowsAfter, 0, "down", at);
}

function hasSameQuery(before: ListedRows, after: ListedRows): boolean {
  const [queryBefore, queryAfter] = [ListedRows.query(before), ListedRows.query(after)];
  if (queryBefore === null || queryAfter === null) return queryBefore === queryAfter;
  return queryEquals(queryBefore, queryAfter);
}

/** The row nearest to `removedRowId` in `rowsBefore` that `rowsAfter` still has and that can hold the cursor, or the collapsed row that hides it there. */
function nearestRemainingRowId(
  removedRowId: RowId,
  rowsBefore: ListedRows,
  rowsAfter: ListedRows,
  at: "row" | "cell",
): RowId | undefined {
  const loadedBefore = ListedRows.listEveryLoadedRow(rowsBefore);
  const next = Cursor.nextRowAfterRemoval({
    rowCount: ListedRows.count(loadedBefore),
    removedRowIndex: ListedRows.positionOf(loadedBefore, removedRowId),
    remainingRowIdAt(rowIndex) {
      const [row] = ListedRows.between(loadedBefore, rowIndex, rowIndex + 1);
      if (row === undefined) return undefined;
      const remaining = ListedRows.byId(rowsAfter, row.id);
      return remaining !== undefined && canHoldCursor(remaining.kind, at) ? row.id : undefined;
    },
  });
  return next.kind === "row" ? (ListedRows.rowIdHiding(rowsAfter, next.rowId) ?? next.rowId) : undefined;
}

/** Commits any open edit, then moves the cursor to `location` with `KEEP_FOCUS_AND_SCROLL`. */
function relocateCursorTo(state: DraftGridState, location: CursorLocation): GridDraftTransition {
  const ended = endOpenEdit(state, COMMIT);
  const moved = moveCursorTo(ended.state, location, KEEP_FOCUS_AND_SCROLL);
  return { state: moved.state, changes: [...ended.changes, ...moved.changes] };
}

/** Single caller of `Cursor.moveTo`. Submits a touched draft row that the cursor leaves. */
function moveCursorTo(state: DraftGridState, location: CursorLocation, placement: Placement): GridDraftTransition {
  const left = submitDraftLeftFor(state, location);
  const moved = storeCursor(left.state, Cursor.moveTo(left.state.cursor, location, placement));
  return { state: moved.state, changes: [...left.changes, ...moved.changes] };
}

/** Single caller of `Cursor.extendRange`. Submits a touched draft row that the cursor leaves, as `moveCursorTo` does. */
function extendRangeTo(state: DraftGridState, to: CellLocation, placement: Placement): GridDraftTransition {
  const left = submitDraftLeftFor(state, to);
  const extended = storeCursor(left.state, Cursor.extendRange(left.state.cursor, to, placement));
  return { state: extended.state, changes: [...left.changes, ...extended.changes] };
}

/**
 * When the cursor is about to leave its row for `location` in a different row or
 * at `"none"`, calls `DataSync.leaveDraft` to submit the row it leaves if that is
 * a touched draft (no-op for all other rows, including entry rows).
 *
 * The draft is submitted before the cursor moves. When an answer replaces the
 * rows, `location` can be a row that only the rows about to be stored have, and
 * submitting updates the rows that are stored now. A cursor already at
 * `location` would not be found among them and would be moved again.
 */
function submitDraftLeftFor(state: DraftGridState, location: CursorLocation): GridDraftTransition {
  const from = Cursor.locationOf(state.cursor);
  const isLeavingRow = from.at !== "none" && (location.at === "none" || location.rowId !== from.rowId);
  return isLeavingRow
    ? storeSync(state, (sync) => DataSync.leaveDraft(sync, RowId.levelPath(from.rowId), RowId.rowKey(from.rowId)))
    : { state, changes: [] };
}

/**
 * Removes any row retained via `rowKeyListedForCursor` along the ancestor chain
 * of `rowIdBefore` that the cursor is no longer on or nested under, closing
 * any detail levels under each removed row.
 */
function removeRowsListedForCursor(state: DraftGridState, rowIdBefore: RowId): GridDraftTransition {
  const location = Cursor.locationOf(state.cursor);
  let next = state;
  const changes: GridChange[] = [];
  for (let rowId: RowId | null = rowIdBefore; rowId !== null; rowId = RowId.masterOf(RowId.levelPath(rowId))) {
    const path = RowId.levelPath(rowId);
    const rowsBefore = next.rowsByLevel.get(path);
    if (!rowsBefore || ListedRows.rowKeyListedForCursor(rowsBefore) !== RowId.rowKey(rowId)) continue;
    if (location.at !== "none" && rowIdInLevelAtOrAbove(location.rowId, path) === rowId) continue;
    const { rows, change } = ListedRows.removeRowListedForCursor(rowsBefore, expandedRowsIn(next, path));
    if (change === null) continue;
    const replaced = replaceRows(next, path, rows, change);
    const reconciled = reconcileLevelsAfterRowsMoved(next, replaced.state, path, [rowId]);
    next = reconciled.state;
    for (const each of [...replaced.changes, ...reconciled.changes]) changes.push(each);
  }
  return { state: next, changes };
}

/** Commit directive used when a row removal or hide ends an open edit. Writes the last parsed value, or drops the text if the last report is `"unparsed"`. */
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * Closes the open edit according to `end` (the only function that calls
 * `Cursor.endEdit`). On `"commit"`, writes `end.value` (or the editor's last
 * reported value when `end.value` is `undefined`) to `DataSync` using the
 * row's current values, skipping the write if the value is `"unparsed"` or
 * equals `edit.startValue` via `Object.is`.
 *
 * With `end.value` the editor itself saved, and the rest of a range of one column
 * gets the value as well, also when the edited cell had it already. Leaving an
 * editor gives no value, so it never changes another row.
 */
function endOpenEdit(state: DraftGridState, end: EditEnd): GridDraftTransition {
  const edit = Cursor.editOf(state.cursor);
  const location = Cursor.locationOf(state.cursor);
  if (edit === null || location.at !== "cell" || end.kind === "keep") return { state, changes: [] };
  const ended = storeCursor(state, Cursor.endEdit(state.cursor));
  if (end.kind === "cancel") return ended;

  const report: EditReport = end.value === undefined ? edit.reported : { kind: "value", value: end.value };
  if (report.kind !== "value") return ended;
  const { value } = report;
  const { rowId, colId } = location;
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, rowId);
  if (!row) throw new Error("An edit is open on a row that is not listed");
  const edited = Object.is(value, edit.startValue) ? [] : [{ rowId, colId, rowValues: row.values }];
  const others = end.value === undefined ? [] : cellsFilledByEdit(state, rowId, value);
  if (edited.length + others.length === 0) return ended;
  const cells = [...edited, ...others].map((cell) => ({ ...cell, rowKey: RowId.rowKey(cell.rowId), value }));
  const written = writeCellsIn(ended.state, path, cells);
  return { state: written.state, changes: [...ended.changes, ...written.changes] };
}

/** Returns the cells besides the one on `editedRowId` that an editor's save writes `value` to: those of a range of one column that show another value. */
function cellsFilledByEdit(state: DraftGridState, editedRowId: RowId, value: unknown): readonly CellInRange[] {
  const range = cellRangeOf(state);
  if (range === null || range.firstColId !== range.lastColId) return [];
  return editableCellsOfRange(state).filter((cell) => cell.rowId !== editedRowId && !Object.is(cell.value, value));
}

/** Stores the next `cursor` (returning `state` unchanged if the reference matches) and wraps its `CursorChange` entries as `GridChange` entries. */
function storeCursor(state: DraftGridState, { cursor, changes }: CursorTransition): GridDraftTransition {
  return {
    state: cursor === state.cursor ? state : { ...state, cursor },
    changes: changes.map((change): GridChange => ({ kind: "cursor", change })),
  };
}

/** Returns `rowId` if it is in `path`, its ancestor row in `path` if nested under it, or `undefined` if `path` is not an ancestor of `rowId`. */
function rowIdInLevelAtOrAbove(rowId: RowId, path: LevelPath): RowId | undefined {
  for (
    let currentRowId: RowId | null = rowId;
    currentRowId !== null;
    currentRowId = RowId.masterOf(RowId.levelPath(currentRowId))
  ) {
    if (RowId.levelPath(currentRowId) === path) return currentRowId;
  }
  return undefined;
}
