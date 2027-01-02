// Mutable per-transition builder (`GridDraft`) that constructs the next
// `DraftGridState` step by step while recording `GridChange` entries and
// command `ReplyIds`.
//
// The domain slices (`openLevels`, `rowsByLevel`, `sync`, `cursor`,
// `selectedRows`, `detailsExpansion`, and `rowExpansion`) do not import each
// other, so `GridDraft` coordinates every rule that spans two or more slices.
// After each step, it keeps those slices consistent (for example, relocating
// the cursor, committing or cancelling edits, submitting a touched draft that
// the cursor leaves, removing rows retained only for the cursor, updating
// pending write overlays, opening or closing detail levels, and starting
// fetches for stale mounted levels). One cross-slice rule runs once at the end:
// `finish()` deselects any selected row that is no longer listed or whose level
// is no longer shown. See `cross-slice-rules.test.ts` for an example of each
// rule.
//
// Boundary with callers:
// - `transition` creates one `GridDraft` from the current state, calls
//   `endEdit` and the command or effect-result handlers against it, and passes
//   the `{ state, changes, replyIds }` returned by `finish()` to `finalize`
//   (which derives `effects`, selector `invalidation`, and host `notices`).
// - `GridDraft` methods do not validate or refuse inputs, so callers must pass
//   pre-validated arguments from `parseEdit` and `parseInput` and meet each
//   method's preconditions.
// - Each method replaces the drafted state internally, so callers read
//   `draft.current()` between steps when they need the latest `DraftGridState`.
//
// Example flow inside `transition`:
//
//   const draft = createGridDraft(state);
//   draft.endEdit(first.end);
//   draft.moveCursor(location, placement);
//   const { state: next, changes, replyIds } = draft.finish();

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
  type LevelRow,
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

/** Mutable per-transition builder that updates an immutable `DraftGridState` while preserving cross-slice invariants. */
export type GridDraft = {
  /** Returns the latest drafted `DraftGridState`, reflecting every step run on this draft so far. */
  current(): DraftGridState;
  /**
   * Allocates a `PromiseId` (stored in `replyIds`) and starts an immediate
   * fetch for `path`, even if `path` is hidden or not mounted, replacing any
   * in-flight fetch on `path`. If `path` is not open yet, opens `path` and its
   * sibling detail levels under its master row first (the caller must verify
   * that the master row exists in an open level and can expand details). Any
   * sibling detail level that is not mounted stays stale until it becomes
   * mounted.
   */
  refetchImmediate(path: LevelPath): void;
  /**
   * Stores `query` and resets the page to 1 on the open level at `path`, clears
   * any cell range anchored in `path`, cancels any `focusRow` waiting on
   * `path`, and starts an immediate fetch via `refetchImmediate`. Throws if
   * `path` is not open.
   */
  setQuery(path: LevelPath, query: Query): void;
  /**
   * Stores `page` (keeping the current query) on the open level at `path`,
   * clears any cell range anchored in `path`, cancels any `focusRow` waiting on
   * `path`, and starts an immediate fetch via `refetchImmediate`. Throws if
   * `path` is not open.
   */
  setPage(path: LevelPath, page: PageRequest): void;
  /**
   * Stores the mounted row position range `rows` for the open level at `path`.
   * In a grid whose renderer reports mounted rows, when `path` is mounted, this
   * cancels in-flight fetches (that have no waiting promises) in mounted detail
   * levels under rows that left `rows`, and opens and fetches detail levels
   * under expanded rows that entered `rows`. Cost is proportional to the rows
   * that left and entered plus the mounted detail levels under them. Throws if
   * `path` is not open.
   */
  setMountedRows(path: LevelPath, rows: MountedRange): void;
  /**
   * Initializes `rowsByLevel` (including an initial entry row key when the root
   * level accepts drafts and is writable) and `sync` for the root level, and
   * starts its initial fetch. Records no `GridChange` entries because
   * `createGridState` calls this before deriving initial `effects` with
   * `allEffects`.
   */
  openRoot(): void;
  /**
   * Queues pre-validated cell edits `cells` in the open level at `path`. If any
   * edit targets `path`'s entry row, promotes that entry row to a draft under
   * the same `rowKey` (so a cursor on it stays on the same `RowId`) and appends
   * a new entry row below it under the next draft key in one step.
   */
  writeCells(path: LevelPath, cells: readonly CellEdit[]): void;
  /**
   * Adds an unsubmitted draft row with `values` to the open level at `path`
   * (listed below existing drafts and above any entry row), allocates its
   * `RowId`, and stores `{ rowId }` in `replyIds`.
   */
  addDraft(path: LevelPath, values: DraftRow["values"]): void;
  /**
   * Submits the draft row `rowKey` in `path` (must not already be saving),
   * allocates a `PromiseId`, and stores `{ promiseId }` in `replyIds`.
   */
  submitDraft(path: LevelPath, rowKey: RowKey): void;
  /**
   * Queues removals for `rows` in the open level at `path` (each `rowKey` at
   * most once, none currently saving), allocates one `PromiseId` per row in
   * input order, and stores `{ promiseIds }` in `replyIds`.
   */
  removeRows(path: LevelPath, rows: readonly RowRemoval[]): void;
  /**
   * Runs `transitionSync` against `state.sync`. When `DataSync` changes, stores
   * it, writes confirmed saves into `rowsByLevel` (reconciling detail levels
   * for inserts and removals), moves the cursor and selection for renamed
   * drafts, updates pending write overlays in `rowsByLevel`, and starts fetches
   * for stale mounted levels.
   */
  updateSync(transitionSync: (sync: DataSync) => SyncTransition): void;
  /**
   * Stores updated `rows` for the open level at `path`. Before storing `rows`,
   * relocates the cursor if `rows` removes or disqualifies the cursor's row or
   * an ancestor master row (committing any open edit on the affected row first,
   * or ending an open edit if the edited cell is no longer editable), then
   * expands any collapsed tree ancestor in `rows` that hides the cursor and
   * clears any cell range whose starting row is unlisted. On `"sequence"`
   * changes, also reconciles detail levels and starts fetches for newly mounted
   * stale levels.
   */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /**
   * Stores `detailsExpansion` for `rowIds` in `path` (or every level when
   * `path` is `null`). If collapsing hides the cursor, relocates the cursor up
   * to the outermost collapsed master row first, then opens detail levels under
   * newly expanded mounted rows and starts fetches for stale open descendant
   * levels that became mounted. Already-open detail levels under collapsed rows
   * stay open and hidden.
   */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /**
   * Stores `rowExpansion` for `rowIds` in `path` (or every open level when
   * `path` is `null`) and relists affected levels. If collapsing hides the
   * cursor, relocates the cursor up to the outermost collapsed tree ancestor
   * first, clears any cell range whose starting row became unlisted, and opens
   * and fetches detail levels under newly listed expanded rows. In a grid whose
   * renderer reports mounted rows, reconciles every row now at the mounted
   * positions of each relisted level because collapsing shifts other rows into
   * mounted positions. Never closes a detail level or cancels a fetch.
   */
  setRowExpansion(rowExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /**
   * Expands any rows in `rowIds` (in open level `path`) that are currently
   * collapsed in `rowExpansion`, using the same relisting and detail-level
   * reconciliation as `setRowExpansion`. Does nothing if every row in `rowIds`
   * is already expanded.
   */
  expandRows(path: LevelPath, rowIds: readonly RowId[]): void;
  /**
   * Moves the cursor to a pre-validated `location` with `placement`, clears any
   * active cell range, and cancels any waiting `focusRow`. If the cursor leaves
   * its current row, submits that row when it is a touched draft and removes
   * any cursor-retained row (`rowKeyListedForCursor`) the cursor is no longer
   * on or under. Throws if a cell edit is currently open.
   */
  moveCursor(location: CursorLocation, placement: Placement): void;
  /**
   * Cancels any waiting `focusRow`, allocates a `PromiseId` (stored in
   * `replyIds`), and starts a new waiting `focusRow` targeting
   * `(rowId, colId, placement)` starting from the root level.
   * `continueFocusRow` advances it at the end of each transition.
   */
  startFocusRow(rowId: RowId, colId: ColId | null, placement: Placement): void;
  /** Updates the waiting `focusRow` to wait on `path` (which has an in-flight fetch for its first rows). Throws if no `focusRow` is waiting. */
  setWaitingMovePath(path: LevelPath): void;
  /** Ends the waiting `focusRow` with `outcome` and leaves the cursor where it is. Does nothing if no `focusRow` is waiting. */
  endFocusRow(outcome: FocusRowOutcome): void;
  /**
   * Opens `path` (and its sibling detail levels under its master row) if `path`
   * is not open yet, then starts a fetch if `path` is stale and has no fetch in
   * flight. The caller must verify that `path`'s master row exists in an open
   * level and can expand details.
   */
  fetchFirstRows(path: LevelPath): void;
  /**
   * Moves the cursor to the pre-validated cell `to` in the cursor's current
   * level as the far end of a cell range, cancels any waiting `focusRow`,
   * submits any touched draft row the cursor leaves, and removes any
   * cursor-retained row the cursor leaves. Throws if the cursor is not on a
   * cell or if an edit is open.
   */
  extendRange(to: CellLocation, placement: Placement): void;
  /** Clears the active cell range while leaving the cursor at its current location. Does nothing if no range is active. */
  clearRange(): void;
  /** Selects (`areSelected === true`) or deselects (`areSelected === false`) the pre-validated `rowIds`, leaving all other selected rows unchanged. */
  setRowsSelected(rowIds: readonly RowId[], areSelected: boolean): void;
  /** Replaces the current selection with the pre-validated `rowIds`, deselecting every other selected row across the grid. */
  selectOnlyRows(rowIds: readonly RowId[]): void;
  /** Stores `rowId` as the anchor row for the next Shift-selection run. Records no `GridChange` because no view or effect reads `rowSelectionStart`. */
  setRowSelectionStart(rowId: RowId): void;
  /**
   * Allocates a new edit ID, opens a cell editor on the cursor's current cell
   * with `start` and `startValue`, and cancels any waiting `focusRow`. The
   * caller must validate editability first. Throws if the cursor is not on a
   * cell or if an edit is already open.
   */
  openEdit(start: CellEditorStart, startValue: unknown): void;
  /** Stores the open editor's latest `report` on `state.cursor` without recording a `GridChange`. Throws if no edit is open. */
  reportEditValue(report: EditReport): void;
  /**
   * Ends the open cell edit according to `end` (`"keep"`, `"cancel"`, or
   * `"commit"`). Does nothing if no edit is open or `end.kind === "keep"`. On
   * `"commit"`, writes the parsed value when it differs from `edit.startValue`
   * by `Object.is`, and when `end.value` is defined (an explicit editor save)
   * also fills every other editable cell in a single-column cell range whose
   * value differs from `end.value`.
   */
  endEdit(end: EditEnd): void;
  /**
   * Disposes the grid: ends every waiting write, fetch, and `focusRow` promise
   * as `"disposed"`, sets `life` to `"disposed"`, clears open levels, loaded
   * rows, expansion maps, cursor, selection, and `rowSelectionStart` so no host
   * row data stays referenced, and records `{ kind: "disposed" }`.
   */
  dispose(): void;
  /** Appends a `GridChange` not produced by a slice update (such as `hostError`, `cellActivated`, `rowActivated`, or `pagerReached`). */
  recordChange(change: GridChange): void;
  /**
   * Deselects any selected row that the transition took off its list or whose
   * level is no longer shown (and records `selectedRowsReordered` if any level
   * with selected rows was relisted). Returns the final `DraftGridState`, all
   * recorded `GridChange` entries, and any `replyIds` allocated by the command.
   */
  finish(): GridDraftTransition & { readonly replyIds: ReplyIds };
};

/** Drafted next state (before `finalize` recomputes `effects`) paired with the `GridChange` entries recorded for it. */
export type GridDraftTransition = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
};

/** IDs allocated during a command and merged into the caller's `GridReply`. */
export type ReplyIds = {
  /** Allocated by `refetchImmediate`, `setQuery`, `setPage`, `submitDraft`, and `startFocusRow` so `promiseEnded` notices can report the outcome of that fetch, save, or move. */
  readonly promiseId?: PromiseId;
  /** Allocated by `removeRows`, one `PromiseId` per removed row in input order. */
  readonly promiseIds?: readonly PromiseId[];
  /** Allocated by `addDraft` for the newly created draft row. */
  readonly rowId?: RowId;
};

// ============================================================================
// Constructors
// ============================================================================

/** Creates a `GridDraft` initialized from `initial` with no recorded changes or `replyIds`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];
  let replyIds: ReplyIds = {};

  /**
   * Stores `step` on the draft, then removes any row retained only for the
   * cursor (`rowKeyListedForCursor`) if `step` moved the cursor off that row
   * and out of its detail levels. Running cleanup after the full step prevents
   * removing a retained row from a level whose rows `step` is about to replace.
   */
  function advance(step: GridDraftTransition): void {
    const cursorBefore = Cursor.locationOf(state.cursor);
    storeStep(step);
    if (cursorBefore.at !== "none") storeStep(removeRowsListedForCursor(state, cursorBefore.rowId));
  }

  function storeStep(step: GridDraftTransition): void {
    state = step.state;
    // Looping avoids overflowing the call stack with `changes.push(...step.changes)` when many levels expand at once.
    for (const change of step.changes) changes.push(change);
  }

  /**
   * Opens `path` and its sibling detail levels under its master row if `path`
   * is not open yet, even when that master row is collapsed, hidden, or not
   * mounted. Requires the caller to verify that the master row exists in an
   * open level.
   */
  function openIfNotOpen(path: LevelPath): void {
    const masterRowId = RowId.masterOf(path);
    if (masterRowId === null || OpenLevels.isOpen(state.openLevels, path)) return;
    advance(reconcileDetailLevelsForRows(state, RowId.levelPath(masterRowId), [], masterRowId));
  }

  function refetchImmediate(path: LevelPath): void {
    openIfNotOpen(path);
    const promiseId = state.nextPromiseId;
    replyIds = { promiseId };
    advance(
      storeSync({ ...state, nextPromiseId: promiseId + 1 }, (sync) => DataSync.refetchImmediate(sync, path, promiseId)),
    );
  }

  function clearRange(): void {
    advance(storeCursor(state, Cursor.clearRange(state.cursor)));
  }

  /** Clears an active cell range anchored in `path` because sorting, filtering, or paging `path` can separate the range's endpoints and include rows the user did not pick. */
  function clearRangeIn(path: LevelPath): void {
    const rangeStart = Cursor.rangeStartOf(state.cursor);
    if (rangeStart !== null && RowId.levelPath(rangeStart.rowId) === path) clearRange();
  }

  function endFocusRow(outcome: FocusRowOutcome): void {
    advance(storeCursor(state, Cursor.endWaitingMove(state.cursor, outcome)));
  }

  /** Cancels a `focusRow` waiting on `path` because it was waiting for the level's previous query and page. */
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

    // Neither method records a `GridChange` for the stored query or page because `refetchImmediate` records a `"load"` change for `path`, so `finalize` recomputes effects and invalidates topics for `path`.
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
      // Value-only updates keep row identities and kinds unchanged, so only `"sequence"` changes can open or close detail levels.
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
      // When the renderer reports mounted rows, an expanded master row outside the mounted range has not opened its detail levels yet.
      openIfNotOpen(path);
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

/**
 * Builds the `ExpandedRows` check for `path` from `state.rowExpansion`. Returns
 * `"every"` when all rows in `path` are expanded so `ListedRows` can skip
 * per-row lookups, and otherwise returns a predicate checking
 * `Expansion.isExpanded`.
 */
export function expandedRowsIn({ rowExpansion }: DraftGridState, path: LevelPath): ExpandedRows {
  if (Expansion.isEveryRowExpanded(rowExpansion, path)) return "every";
  return (rowId) => Expansion.isExpanded(rowExpansion, rowId);
}

/**
 * Returns the `RowKey` in `path` that `ListedRows.replaceNodes` should retain
 * if a fetch answer omits it, so a background refetch cannot move typing onto a
 * neighboring row. That row is either the cursor's own row in `path`, or the
 * ancestor master row in `path` above the cursor's level.
 *
 * Returns `null` when the cursor is at `"none"`, when `path` is neither the
 * cursor's level nor an ancestor level, when `path` has no loaded entry in
 * `rowsByLevel`, or when the cursor's row has no editable cell (for example on
 * a group header or in a read-only level, where keystrokes cannot edit the next
 * row). Also returns `null` when `path`'s loaded rows are from a different
 * query or page than `openLevels` currently requests, because the user asked
 * for different rows. One exception applies: if an editor is open on the
 * cursor's own row in `path`, its `RowKey` is still returned so an arriving
 * fetch never closes an open editor.
 */
export function rowKeyCursorStaysOn(state: DraftGridState, path: LevelPath): RowKey | null {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return null;
  const rowId = rowIdInLevelAtOrAbove(location.rowId, path);
  const rows = state.rowsByLevel.get(path);
  if (rowId === undefined || rows === undefined || !hasEditableCell(state, location.rowId)) return null;

  const isRowEdited = rowId === location.rowId && Cursor.editOf(state.cursor) !== null;
  if (isRowEdited) return RowId.rowKey(rowId);

  const { openLevels } = state;
  const [askedQuery, askedPage] = [OpenLevels.queryOf(openLevels, path), OpenLevels.pageOf(openLevels, path)];
  return ListedRows.areOfOldQueryOrPage(rows, askedQuery, askedPage) ? null : RowId.rowKey(rowId);
}

// ============================================================================
// Internal
// ============================================================================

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
 * Runs `transitionSync` against `state.sync`, stores the returned `DataSync`,
 * and runs the four follow-up lists from `SyncTransition` in order:
 * 1. `saved`: writes confirmed edits, inserts, and removals into `rowsByLevel`.
 * 2. `renamed`: moves the cursor and selection from a saved draft's temporary
 *    `RowId` to its server-assigned `RowId`.
 * 3. `pendingChanged`: updates pending write overlays in `rowsByLevel` (listing
 *    new drafts and removing saved or cancelled drafts).
 * 4. `stalePaths`: starts fetches for stale levels that are currently mounted.
 *
 * Steps 1–3 must run in that order when a commit saves a draft while the cursor
 * is on it: step 1 adds the saved row to `rowsByLevel`, step 2 moves the cursor
 * to the saved row's `RowId`, and step 3 removes the draft row. If step 3 ran
 * before step 2, `replaceRows` would relocate the cursor to a neighboring row
 * when the draft row was removed.
 */
function storeSync(state: DraftGridState, transitionSync: (sync: DataSync) => SyncTransition): GridDraftTransition {
  const synced = transitionSync(state.sync);
  // `DataSync` returns the same reference when nothing changed (for example, when the cursor leaves a row that is not a touched draft).
  if (synced.sync === state.sync) return { state, changes: [] };

  let next: DraftGridState = { ...state, sync: synced.sync };
  const changes = synced.changes.map((change): GridChange => ({ kind: "sync", change }));
  // `DataSync` does not emit a `SyncChange` for every write update, so `finalize` reads `{ kind: "writes" }` to invalidate the `grid` and `failedWrites` topics.
  if (!DataSync.hasSameWrites(state.sync, synced.sync)) changes.push({ kind: "writes" });
  const storeStep = (step: GridDraftTransition) => {
    next = step.state;
    for (const change of step.changes) changes.push(change);
  };

  // A single commit answer can contain saves for the committed level and, via `masterValues`, for its parent level.
  for (const path of new Set(synced.saved.map((saved) => saved.path))) {
    const savedInLevel = synced.saved.filter((saved) => saved.path === path);
    storeStep(putConfirmedSavesInRows(next, path, savedInLevel));
  }
  for (const renamed of synced.renamed) storeStep(renameRowIfLoaded(next, renamed));
  for (const [path, changedRowKeys] of groupRowKeysByPath(synced.pendingChanged)) {
    storeStep(replacePendingWritesInRows(next, path, changedRowKeys));
  }
  // Unmounted stale levels stay stale until they become mounted, when `reconcileLevelsAfterExpansion` starts their fetches.
  for (const path of synced.stalePaths) {
    if (isLevelMounted(next, path)) storeStep(storeSync(next, (sync) => DataSync.fetchStale(sync, path)));
  }

  return { state: next, changes };
}

/**
 * Writes all confirmed saves for `path` into `rowsByLevel` in one update
 * without triggering a refetch, then reconciles detail levels once if any save
 * inserted or removed a row.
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
  // A removed row's detail levels close, and if it was a collapsed tree parent, any expanded detail levels under the newly listed rows open and stale ones start fetching.
  const reconciled = reconcileLevelsAfterRowsMoved(state, replaced.state, path, rowIdsInsertedOrRemoved);
  return { state: reconciled.state, changes: [...replaced.changes, ...reconciled.changes] };
}

/**
 * Moves the cursor (and range start) and row selection from `rowIdBefore` to
 * `rowIdAfter` when the saved row is loaded in `path`.
 */
function renameRowIfLoaded(state: DraftGridState, { path, rowIdBefore, rowIdAfter }: RowRenamed): GridDraftTransition {
  // `ListedRows.byId` includes hidden loaded rows, so the cursor still moves onto a saved row hidden under a collapsed tree parent and `replacePendingWritesInRows` then expands that parent.
  // If the data source's filter omitted the saved row, `byId` returns `undefined`, so the cursor stays on the draft until step 3 removes the draft and relocates the cursor.
  const isSavedRowLoaded = ListedRows.byId(rowsAt(state, path), rowIdAfter) !== undefined;
  if (!isSavedRowLoaded) return { state, changes: [] };
  const renamed = storeCursor(state, Cursor.renameRow(state.cursor, rowIdBefore, rowIdAfter));
  if (!SelectedRows.isSelected(state.selectedRows, rowIdBefore)) return renamed;
  const deselected = putRowsSelected(renamed.state, [rowIdBefore], false);
  const selected = putRowsSelected(deselected.state, [rowIdAfter], true);
  return { state: selected.state, changes: [...renamed.changes, ...deselected.changes, ...selected.changes] };
}

/** Selects or deselects only the `rowIds` whose selection state differs from `areSelected`. */
function putRowsSelected(state: DraftGridState, rowIds: readonly RowId[], areSelected: boolean): GridDraftTransition {
  const changed = rowIds.filter((rowId) => SelectedRows.isSelected(state.selectedRows, rowId) !== areSelected);
  if (changed.length === 0) return { state, changes: [] };
  const selectedRows = SelectedRows.setRowsSelected(state.selectedRows, changed, areSelected);
  return { state: { ...state, selectedRows }, changes: [{ kind: "rowsSelected", rowIds: changed }] };
}

/** Returns `true` when `change` may have taken a row off its listed rows or hidden its level. Value-only cell updates never do either. */
function canUnlistRows(change: GridChange): boolean {
  return (
    change.kind === "detailsExpansion" ||
    change.kind === "levels" ||
    (change.kind === "rows" && change.change.kind === "sequence")
  );
}

/**
 * Deselects every selected row whose level is no longer shown or that a
 * relisted level no longer lists, and records `selectedRowsReordered` if any
 * level that had selected rows was relisted. A listed row scrolled outside the
 * mounted range stays selected because its level is still shown.
 *
 * Checks `isLevelShown` once per level that has selected rows, and inspects a
 * level's selected rows only when that level had a `"sequence"` change, so
 * opening or scrolling unrelated levels does not scan selected rows elsewhere.
 */
function deselectUnlistedRows(state: DraftGridState, changes: readonly GridChange[]): GridDraftTransition {
  const paths = SelectedRows.paths(state.selectedRows);
  if (paths.length === 0) return { state, changes: [] };

  const relistedPaths = relistedPathsOf(changes);
  const unlisted = paths.flatMap((path) => {
    if (!isLevelShown(state, path)) return SelectedRows.rowIdsIn(state.selectedRows, path);
    if (!relistedPaths.has(path)) return [];
    const rows = rowsAt(state, path);
    return SelectedRows.rowIdsIn(state.selectedRows, path).filter((rowId) => ListedRows.positionOf(rows, rowId) < 0);
  });
  const deselected = putRowsSelected(state, unlisted, false);
  if (!paths.some((path) => relistedPaths.has(path))) return deselected;
  return { state: deselected.state, changes: [...deselected.changes, { kind: "selectedRowsReordered" }] };
}

/** Collects every `LevelPath` that had a `rows` `"sequence"` change in `changes`. */
function relistedPathsOf(changes: readonly GridChange[]): ReadonlySet<LevelPath> {
  return new Set(
    changes.flatMap((each) => (each.kind === "rows" && each.change.kind === "sequence" ? [each.path] : [])),
  );
}

/**
 * Updates the pending write overlay on `path` in `rowsByLevel`. Because drafts
 * are pending writes, `ListedRows.replacePending` lists new drafts and removes
 * saved or cancelled drafts here.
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

  // If a fetch had already placed a saved row under a collapsed tree parent, `replaceRows` expanded that parent to keep the
  // cursor listed, so expanded detail levels under the newly listed rows open and stale ones start fetching.
  const reconciled = reconcileLevelsAfterExpansion(state, replaced.state, path, "all");
  return { state: reconciled.state, changes: [...replaced.changes, ...reconciled.changes] };
}

/** Returns the `ListedRows` of an open level `path`, throwing if `rowsByLevel` has no entry for `path`. */
function rowsAt(state: DraftGridState, path: LevelPath): ListedRows {
  const rows = state.rowsByLevel.get(path);
  if (rows === undefined) throw new Error(`Expected open level to have rows: ${LevelPath.serialize(path)}`);
  return rows;
}

/** Groups `pendingChanged` entries by `LevelPath` into a map of changed `RowKey` sets. */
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
 * Reconciles open detail levels under `rowIds` (or `"all"` rows) of `path`
 * against `path`'s current rows and `detailsExpansion`.
 *
 * Calls `OpenLevels.followRows` to open and close detail levels, then
 * initializes `rowsByLevel` and `sync` for opened levels and removes them for
 * closed levels. Collapsed, hidden, or unmounted rows keep their already-open
 * detail levels in a hidden state. When `askedRowId` is set, detail levels
 * under `askedRowId` open even if `path` is hidden or `askedRowId` is collapsed
 * or unmounted.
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
 * Builds the `RowQuestions` callbacks that `OpenLevels.followRows` calls to
 * inspect `rows` and `detailsExpansion` at `path`. When `path` is not mounted,
 * `mountedAndExpandedAmong` returns `[]` so unmounted levels keep their
 * already-open detail levels and open no new ones. In a grid whose renderer
 * reports mounted rows, `"all"` inspects only the mounted row positions of
 * `path` so its cost stays proportional to the mounted range.
 */
function rowQuestionsOf(state: DraftGridState, path: LevelPath, rows: ListedRows): RowQuestions {
  return {
    mountedAndExpandedAmong(rowIds) {
      if (!isLevelMounted(state, path)) return [];
      if (rowIds !== "all") {
        return expandedAmong(state, ListedRows.idsAmong(rows, rowIds)).filter((rowId) => isRowMounted(state, rowId));
      }
      const mountedRows = OpenLevels.mountedRowsOf(state.openLevels, path);
      if (mountedRows !== "all") return expandedAmong(state, rowIdsAt(rows, mountedRows));
      const candidates = Expansion.candidates(state.detailsExpansion, path, ListedRows.count(rows));
      return expandedAmong(state, ListedRows.idsAmong(rows, candidates));
    },
    canExpandDetails(rowId) {
      const row = ListedRows.byId(rows, rowId);
      return row !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, row);
    },
  };
}

/**
 * Updates `rowsByLevel` and `sync` for each `"opened"` and `"closed"` entry in
 * `levelChanges`:
 * - Opened level: initializes `ListedRows` and opens `path` in `sync` via
 *   `openRowsAndSync`, skipping its `sync` changes because `finalize` already
 *   recomputes effects and invalidates topics from the `"opened"` `levels`
 *   change.
 * - Closed level: closes `path` in `sync` (collecting any resulting `sync`
 *   changes) and deletes `path` from `rowsByLevel`.
 */
function updateRowsAndSyncForLevelChanges(
  state: DraftGridState,
  levelChanges: readonly LevelsChange[],
): GridDraftTransition {
  let next = state;
  const changes: GridChange[] = [];
  for (const { kind, path } of levelChanges) {
    if (kind === "opened") {
      // Skip `sync` changes here because `finalize` already recomputes the fetch effect from the `"opened"` `levels` change.
      next = openRowsAndSync(next, path);
      continue;
    }
    const closed = storeSync(next, (sync) => DataSync.close(sync, path));
    next = { ...closed.state, rowsByLevel: closed.state.rowsByLevel.delete(path) };
    for (const change of closed.changes) changes.push(change);
  }
  return { state: next, changes };
}

/**
 * Creates the initial `ListedRows` for a newly opened `path` (carrying over any
 * existing pending writes from `sync` and allocating an initial entry row key
 * when `path` accepts drafts and is writable), stores it in `rowsByLevel`, and
 * opens `path` in `sync` (which starts a fetch immediately if `path` is
 * mounted).
 */
function openRowsAndSync(state: DraftGridState, path: LevelPath): DraftGridState {
  const hasEntryRow =
    OpenLevels.canCreateDrafts(state.openLevels, path) && state.writableLevelNames.includes(LevelPath.levelName(path));
  const entryRowKey = hasEntryRow ? createDraftKey(state.nextDraftNumber) : null;
  const rows = ListedRows.create(path, DataSync.pendingAt(state.sync, path), entryRowKey);
  const opened = {
    ...state,
    rowsByLevel: state.rowsByLevel.set(path, rows),
    nextDraftNumber: state.nextDraftNumber + (hasEntryRow ? 1 : 0),
  };
  return storeSync(opened, (sync) => DataSync.open(sync, path)).state;
}

/**
 * Queues cell edits `cells` in `DataSync` (the single pathway for cell writes).
 * If any edit targets `path`'s current entry row, adds a draft under that entry
 * row's key first (so a cursor on it stays on the same `RowId`), writes
 * `cells`, and appends a new entry row below it under the next draft key in one
 * step.
 */
function writeCellsIn(state: DraftGridState, path: LevelPath, cells: readonly CellEdit[]): GridDraftTransition {
  const entryRowKey = ListedRows.entryRowKey(rowsAt(state, path));
  const isEntryRowWritten = entryRowKey !== null && cells.some(({ rowKey }) => rowKey === entryRowKey);
  if (!isEntryRowWritten) return storeSync(state, (sync) => DataSync.writeCells(sync, path, cells));

  const added = storeSync(state, (sync) => DataSync.addDraft(sync, path, { rowKey: entryRowKey, values: {} }));
  const written = storeSync(added.state, (sync) => DataSync.writeCells(sync, path, cells));
  const draftNumber = written.state.nextDraftNumber;
  const listed = ListedRows.setEntryRowKey(rowsAt(written.state, path), createDraftKey(draftNumber));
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
 * collapsed tree ancestor in `rows` that hides the cursor, stores `rows` for
 * `path`, and clears any cell range whose starting row is unlisted. If
 * relocating the cursor committed an open edit or submitted a touched draft,
 * overlays that new pending write onto `rows` because `rows` was built before
 * relocation.
 *
 * A fetch for another query or page can move the cursor off `path`'s entry row,
 * while `rowKeyCursorStaysOn` keeps an entry row when an editor is open on it.
 * Because relocation therefore never commits a value into the entry row,
 * `replacePending` never needs to allocate a new entry row key here.
 */
function replaceRows(
  state: DraftGridState,
  path: LevelPath,
  rows: ListedRows,
  change: RowsChange,
): GridDraftTransition {
  const relocated = relocateCursorBeforeRowUpdate(state, path, rows);

  // Cursor relocation can write only to the row the cursor was on (committing an open edit or submitting a touched draft).
  let rowsAfterRelocation = rows;
  const locationBefore = Cursor.locationOf(state.cursor);
  if (relocated.state.sync !== state.sync && locationBefore.at !== "none") {
    const pending = DataSync.pendingAt(relocated.state.sync, path);
    const writtenRowKeys = new Set([RowId.rowKey(locationBefore.rowId)]);
    rowsAfterRelocation = ListedRows.replacePending(rows, pending, writtenRowKeys).rows;
  }

  const expanded = expandRowsHidingCursor(relocated.state, path, rowsAfterRelocation);
  const rowsByLevel = expanded.state.rowsByLevel.set(path, expanded.rows);
  const ranged = clearRangeFromUnlistedRow({ ...expanded.state, rowsByLevel });
  return {
    state: ranged.state,
    changes: [...relocated.changes, ...expanded.changes, { kind: "rows", path, change }, ...ranged.changes],
  };
}

/** Clears the active cell range when its starting row is no longer listed, because a range missing its start cell covers no cells. */
function clearRangeFromUnlistedRow(state: DraftGridState): GridDraftTransition {
  const rangeStart = Cursor.rangeStartOf(state.cursor);
  if (rangeStart === null) return { state, changes: [] };
  const rows = state.rowsByLevel.get(RowId.levelPath(rangeStart.rowId));
  if (rows && ListedRows.positionOf(rows, rangeStart.rowId) >= 0) return { state, changes: [] };
  return storeCursor(state, Cursor.clearRange(state.cursor));
}

/**
 * Expands every collapsed tree ancestor in `rows` that hides the cursor's row
 * (or the ancestor master row in `path` above the cursor) and relists `rows`.
 * Runs when a fetch or save moves the cursor's row under a collapsed group or
 * tree parent (for example after editing a grouped column), so the cursor stays
 * on its row.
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

/** Relocates the cursor if any ancestor master row was collapsed, stores `detailsExpansion`, and reconciles descendant levels and fetches. */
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

/**
 * Relocates the cursor if collapsing hides its row or an ancestor master row,
 * stores `rowExpansion`, relists affected open levels, clears any cell range
 * whose starting row became unlisted, and reconciles detail levels under newly
 * listed or newly mounted rows.
 */
function replaceRowExpansion(
  state: DraftGridState,
  rowExpansion: Expansion,
  path: LevelPath | null,
  rowIds: SomeRows<RowId>,
): GridDraftTransition {
  const relocated = relocateCursorFromCollapsedRows(state, rowExpansion);
  let next: DraftGridState = { ...relocated.state, rowExpansion };
  const changes: GridChange[] = [...relocated.changes, { kind: "rowExpansion", path, rowIds }];
  const storeStep = (step: GridDraftTransition) => {
    next = step.state;
    for (const change of step.changes) changes.push(change);
  };

  const relistedPaths: LevelPath[] = [];
  // Net change in listed row count across relisted levels (negative after a collapse).
  let addedCount = 0;
  for (const each of path === null ? OpenLevels.paths(next.openLevels) : [path]) {
    const rowsBefore = rowsAt(next, each);
    const { rows, change } = ListedRows.relist(rowsBefore, expandedRowsIn(next, each));
    if (change === null) continue;
    next = { ...next, rowsByLevel: next.rowsByLevel.set(each, rows) };
    changes.push({ kind: "rows", path: each, change });
    relistedPaths.push(each);
    addedCount += ListedRows.count(rows) - ListedRows.count(rowsBefore);
  }
  storeStep(clearRangeFromUnlistedRow(next));

  if (!OpenLevels.isEveryRowMounted(next.openLevels)) {
    // Collapsing rows also shifts lower rows into mounted positions, so reconcile the current mounted range of each relisted level.
    for (const each of relistedPaths) {
      storeStep(reconcileLevelsAfterExpansion(state, next, each, mountedRowIdsIn(next, each)));
    }
    return { state: next, changes };
  }

  // Collapsing only hides rows, and already-open detail levels under hidden rows stay open as they are.
  if (addedCount <= 0) return { state: next, changes };
  const listedAgain = path === null || rowIds === "all" ? "all" : rowIdsBelow(rowsAt(next, path), rowIds, addedCount);
  storeStep(reconcileLevelsAfterExpansion(state, next, path, listedAgain));
  return { state: next, changes };
}

/**
 * Returns the listed `RowId`s in the `rowCount` positions immediately below
 * each listed row in `rowIds`, deduplicated and in listed order. When expanding
 * `rowIds` added `rowCount` newly listed rows in total, every newly listed row
 * falls within those windows (a row in `rowIds` that is itself hidden added no
 * listed rows).
 */
function rowIdsBelow(rows: ListedRows, rowIds: readonly RowId[], rowCount: number): readonly RowId[] {
  const positions = rowIds.map((rowId) => ListedRows.positionOf(rows, rowId)).filter((position) => position >= 0);
  const below: RowId[] = [];
  let end = 0;
  // Windows below consecutive expanded rows can overlap, so each window starts at or after the previous window's end.
  for (const position of positions.sort((a, b) => a - b)) {
    const from = Math.max(position + 1, end);
    end = position + 1 + rowCount;
    for (const rowId of rowIdsAt(rows, { from, to: end })) below.push(rowId);
  }
  return below;
}

/** Returns the listed `RowId`s at positions `[from, to)` in listed order. */
function rowIdsAt(rows: ListedRows, { from, to }: MountedRange): readonly RowId[] {
  return ListedRows.referencesBetween(ListedRows.sequence(rows), from, to).map(({ id }) => id);
}

/** Returns the subset of `rowIds` whose details are expanded in `state.detailsExpansion`. */
function expandedAmong({ detailsExpansion }: DraftGridState, rowIds: readonly RowId[]): readonly RowId[] {
  return rowIds.filter((rowId) => Expansion.isExpanded(detailsExpansion, rowId));
}

/** Returns the `RowId`s currently at the mounted positions of the open level at `path`, or `[]` when the grid mounts every row (`mountedRows === "all"`). */
function mountedRowIdsIn(state: DraftGridState, path: LevelPath): readonly RowId[] {
  const mountedRows = OpenLevels.mountedRowsOf(state.openLevels, path);
  return mountedRows === "all" ? [] : rowIdsAt(rowsAt(state, path), mountedRows);
}

/**
 * Returns the listed `RowId`s at positions in `range` that fall outside
 * `other`. Inspects only the non-overlapping slices, so its cost is
 * proportional to those slices.
 */
function rowIdsOnlyIn(rows: ListedRows, range: MountedRange, other: MountedRange): readonly RowId[] {
  return [
    ...rowIdsAt(rows, { from: range.from, to: Math.min(range.to, other.from) }),
    ...rowIdsAt(rows, { from: Math.max(range.from, other.to), to: range.to }),
  ];
}

/**
 * Returns the open detail levels under the expanded rows of `rowIds`, plus
 * recursively the open detail levels under the mounted and expanded rows of
 * those levels at any depth, parents before children. Because the walk visits
 * only mounted rows at each depth, it skips open detail levels kept for rows
 * that were scrolled outside the mounted range.
 */
function mountedLevelsUnder(state: DraftGridState, rowIds: readonly RowId[]): readonly LevelPath[] {
  return expandedAmong(state, rowIds)
    .flatMap((rowId) => OpenLevels.detailsOf(state.openLevels, rowId))
    .flatMap((path) => [path, ...mountedLevelsUnder(state, mountedRowIdsIn(state, path))]);
}

/**
 * Stores `mountedRows` for `path` in `openLevels`. When the renderer reports
 * mounted rows (`mountedBefore !== "all"`) and `path` is mounted, cancels
 * in-flight fetches (without waiting promises) under rows that left the mounted
 * range, then opens and fetches detail levels under expanded rows that entered
 * the mounted range. If `path` is not mounted, no level under it is mounted
 * before or after, so no fetches are cancelled or started.
 *
 * Only `setMountedRows` cancels fetches, because a server handles only a few
 * concurrent requests and rows where the user stops after a fast scroll would
 * otherwise wait behind fetches for rows scrolled past. Fetches under a
 * collapsed row (see `docs/data-sources.md`) or under a row shifted out of the
 * mounted range by a sort or row update finish normally.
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
 * Reconciles detail levels under `rowIds` of `path` after a `"sequence"` change.
 * When the renderer reports mounted rows, reconciles `rowIds` first (closing
 * detail levels for removed or disqualified rows) and then runs
 * `reconcileLevelsAfterExpansion` for the rows now at the mounted positions of
 * `path`. When the grid mounts every row, runs `reconcileLevelsAfterExpansion`
 * across `"all"` rows of `path` if `before` had hidden rows (so stale detail
 * levels under rows that moved out from under a collapsed tree parent start
 * fetching), and otherwise reconciles only `rowIds`.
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
  return ListedRows.hasHiddenRows(rowsAt(before, path))
    ? reconcileLevelsAfterExpansion(before, after, path, "all")
    : reconcileDetailLevelsForRows(after, path, rowIds);
}

/**
 * Opens detail levels and starts fetches for stale mounted levels under
 * `rowIds` of `path` (or every open level when `path` is `null`) after one of
 * three updates:
 * - `detailsExpansion` changed for `rowIds`.
 * - `rowIds` entered mounted positions (via `setMountedRows` or a row update).
 * - `rowIds` previously hidden under a collapsed tree parent became listed.
 *
 * `before` is the state prior to the update, and `after` already stores the new
 * expansion, rows, mounted positions, and any cursor relocation. None of those
 * updates removes a loaded row, so no open level needs to close here.
 *
 * First opens detail levels for newly expanded rows in `changedPath` (when
 * `changedPath` is mounted), then walks already-open descendant levels under
 * those rows:
 * - Unmounted level (an ancestor is collapsed, hidden, or not mounted): skipped
 *   so any in-flight fetch finishes and loaded rows stay cached.
 * - Mounted level (every ancestor is expanded, listed, and mounted): starts a
 *   fetch if stale, and reconciles its rows' detail levels unless the level was
 *   already mounted in `before` with unchanged `detailsExpansion` for its list
 *   and the same `RowSequence` reference.
 *
 * In a grid that mounts every row, the walk visits every open descendant level
 * under `rowIds`. In a grid whose renderer reports mounted rows, the walk
 * visits only mounted rows and the open detail levels under them because detail
 * levels of scrolled-past rows stay open without bound.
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
  // When `path` is `null`, starting from the root covers the root's rows and every open descendant level.
  const changedPath = path ?? OpenLevels.rootPath(after.openLevels);
  const isEveryRowMounted = OpenLevels.isEveryRowMounted(next.openLevels);
  const rowsToFollow = (each: LevelPath) => (isEveryRowMounted ? "all" : mountedRowIdsIn(next, each));
  storeStep(reconcileDetailLevelsForRows(next, changedPath, rowIds === "all" ? rowsToFollow(changedPath) : rowIds));
  const openUnder = isEveryRowMounted
    ? OpenLevels.under(next.openLevels, changedPath, rowIds)
    : mountedLevelsUnder(next, rowIds === "all" ? mountedRowIdsIn(next, changedPath) : rowIds);
  // Levels opened during this loop are not in `openUnder` because `openRowsAndSync` already started their initial fetch and they have no loaded rows yet.
  for (const each of openUnder) {
    if (!isLevelMounted(next, each)) continue;
    storeStep(storeSync(next, (sync) => DataSync.fetchStale(sync, each)));
    if (!isMountedAsBefore(each)) storeStep(reconcileDetailLevelsForRows(next, each, rowsToFollow(each)));
  }
  return { state: next, changes };
}

/** Returns `true` when `before` and `after` share the same `RowSequence` reference (or both are `undefined`). */
function hasSameSequence(before: ListedRows | undefined, after: ListedRows | undefined): boolean {
  return (before && ListedRows.sequence(before)) === (after && ListedRows.sequence(after));
}

/** `Placement` for automatic cursor relocations so keyboard focus and scroll position stay unchanged. */
const KEEP_FOCUS_AND_SCROLL: Placement = { focus: "keep", scroll: "keep" };

/**
 * Relocates the cursor up to the outermost collapsed master row (which stays in
 * a shown level) if `detailsExpansion` collapses any ancestor master row above
 * the cursor. Returns unchanged if the cursor is at `"none"` or no ancestor
 * master row is collapsed.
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
 * Relocates the cursor up to the outermost collapsed tree ancestor if
 * `rowExpansion` collapses a tree row hiding the cursor's row or hiding an
 * ancestor master row on the way to the root. Draft and entry rows have no tree
 * ancestors, so they are affected only if an ancestor master row above their
 * level is hidden.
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
 * Performs the `CursorRelocation` returned by `findCursorRelocation` before
 * `rowsAfter` replaces the rows of `path`. Runs before `rowsAfter` is stored
 * because committing an open edit reads the row's current values from
 * `state.rowsByLevel`, which `rowsAfter` might no longer contain.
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

/** Cursor action computed by `findCursorRelocation` when a level's rows are replaced. */
type CursorRelocation =
  /** The cursor's row, every ancestor master row above it, and any open edit remain valid. */
  | { readonly kind: "stay" }
  /** The cursor's row still exists and can hold the cursor, while the edited cell is no longer editable, so the cursor stays and the open edit is committed. */
  | { readonly kind: "endEdit" }
  /** The cursor's row or an ancestor master row above it is gone or disqualified, so any open edit is committed and the cursor moves to `location`. */
  | { readonly kind: "moveTo"; readonly location: CursorLocation };

const STAY: CursorRelocation = { kind: "stay" };

/**
 * Computes what `relocateCursorBeforeRowUpdate` needs to do with the cursor
 * when `rowsAfter` replaces the rows of `path`, without modifying `state`.
 *
 * The update can affect the cursor only through one row in `path`: the cursor's
 * own row, or the ancestor master row in `path` above the cursor's level.
 * - Cursor's own row remains and can hold the cursor: returns `"stay"` if no
 *   edit is open or the edited cell is still editable, and `"endEdit"`
 *   otherwise.
 * - Ancestor master row remains and can expand details: returns `"stay"`. If it
 *   remains and can hold the cursor but can no longer expand details, moves the
 *   cursor onto that master row.
 * - Affected row is removed or can no longer hold the cursor: moves to a
 *   replacement row in `path` chosen by `rowIdInPlaceOf` (the nearest surviving
 *   row when the query and page match, or the first or last row when they
 *   changed), or moves up to `path`'s master row (or `"none"` at the root).
 */
function findCursorRelocation(state: DraftGridState, path: LevelPath, rowsAfter: ListedRows): CursorRelocation {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return STAY;
  const affectedRowId = rowIdInLevelAtOrAbove(location.rowId, path);
  const rowsBefore = state.rowsByLevel.get(path);
  if (affectedRowId === undefined || rowsBefore === undefined) return STAY;
  const isOwnRow = affectedRowId === location.rowId;

  const rowAfter = ListedRows.byId(rowsAfter, affectedRowId);
  const canStillHoldCursor = rowAfter !== undefined && canHoldCursor(rowAfter.kind, location.at);

  if (isOwnRow && canStillHoldCursor) {
    return canOpenEditStay(state, rowsAfter, rowAfter) ? STAY : { kind: "endEdit" };
  }
  // The cursor is inside a detail level under `affectedRowId`, and that detail level closes if `affectedRowId` can no longer expand details.
  if (!isOwnRow && rowAfter !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, rowAfter)) return STAY;
  if (!isOwnRow && canStillHoldCursor) {
    return { kind: "moveTo", location: cursorLocationOnRow(state, affectedRowId) };
  }

  // `affectedRowId` is gone or can no longer hold the cursor, so move to another row in `path`.
  const rowId = rowIdInPlaceOf(affectedRowId, rowsBefore, rowsAfter, location.at);
  if (rowId !== undefined) return { kind: "moveTo", location: cursorLocationOnRow(state, rowId) };

  // No row in `path` can hold the cursor, so move up to `path`'s master row (or `"none"` at the root).
  const masterRowId = RowId.masterOf(path);
  if (masterRowId === null) return { kind: "moveTo", location: { at: "none" } };
  return { kind: "moveTo", location: cursorLocationOnRow(state, masterRowId) };
}

/** Returns `true` when no cell edit is open, or when the edited cell on `rowAfter` still passes `isCellEditable` in `rowsAfter`. */
function canOpenEditStay(state: DraftGridState, rowsAfter: ListedRows, rowAfter: LevelRow): boolean {
  const location = Cursor.locationOf(state.cursor);
  if (Cursor.editOf(state.cursor) === null || location.at !== "cell") return true;
  const path = RowId.levelPath(rowAfter.id);
  const column = OpenLevels.columnOf(state.openLevels, path, location.colId);
  const canWriteLevel = state.writableLevelNames.includes(LevelPath.levelName(path));
  const isRowBeingSaved = ListedRows.isRowBeingSaved(rowsAfter, rowAfter.id);
  return column !== undefined && isCellEditable(rowAfter, column, canWriteLevel, isRowBeingSaved);
}

/**
 * Picks the replacement row in `rowsAfter` when `removedRowId` is gone or
 * disqualified, or returns `undefined` if no row in `rowsAfter` can hold the
 * cursor:
 * - Same query and same page: the nearest surviving row via
 *   `nearestRemainingRowId`.
 * - Same query and an earlier page: the last row in `rowsAfter` that can hold
 *   the cursor.
 * - Different query or a later page: the first row in `rowsAfter` that can hold
 *   the cursor.
 */
function rowIdInPlaceOf(
  removedRowId: RowId,
  rowsBefore: ListedRows,
  rowsAfter: ListedRows,
  at: "row" | "cell",
): RowId | undefined {
  // Levels without paging treat the full list as page 1.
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

/**
 * Finds the row closest to `removedRowId` in `rowsBefore`'s full loaded order
 * (including hidden children so removing a collapsed parent finds its first
 * surviving child) that still exists in `rowsAfter` and can hold the cursor. If
 * that surviving row is hidden under a collapsed tree ancestor in `rowsAfter`,
 * returns that collapsed ancestor. Returns `undefined` if no surviving row can
 * hold the cursor.
 */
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

/** Single caller of `Cursor.moveTo`. Submits any touched draft row the cursor is leaving before moving the cursor. */
function moveCursorTo(state: DraftGridState, location: CursorLocation, placement: Placement): GridDraftTransition {
  const left = submitDraftLeftFor(state, location);
  const moved = storeCursor(left.state, Cursor.moveTo(left.state.cursor, location, placement));
  return { state: moved.state, changes: [...left.changes, ...moved.changes] };
}

/** Single caller of `Cursor.extendRange`. Submits any touched draft row the cursor is leaving before extending the range. */
function extendRangeTo(state: DraftGridState, to: CellLocation, placement: Placement): GridDraftTransition {
  const left = submitDraftLeftFor(state, to);
  const extended = storeCursor(left.state, Cursor.extendRange(left.state.cursor, to, placement));
  return { state: extended.state, changes: [...left.changes, ...extended.changes] };
}

/**
 * Calls `DataSync.leaveDraft` when the cursor is moving off its current row to
 * a different row or to `"none"`, which submits the row if it is a touched
 * draft and does nothing for all other rows (including entry rows).
 *
 * Runs before `Cursor.moveTo` or `Cursor.extendRange` because during a row
 * update `location` can refer to a row that exists only in the incoming
 * `rowsAfter`. Submitting updates the currently stored rows, so if the cursor
 * moved to `location` first, `replaceRows` would not find `location` in the old
 * rows and would relocate the cursor again.
 */
function submitDraftLeftFor(state: DraftGridState, location: CursorLocation): GridDraftTransition {
  const from = Cursor.locationOf(state.cursor);
  const isLeavingRow = from.at !== "none" && (location.at === "none" || location.rowId !== from.rowId);
  return isLeavingRow
    ? storeSync(state, (sync) => DataSync.leaveDraft(sync, RowId.levelPath(from.rowId), RowId.rowKey(from.rowId)))
    : { state, changes: [] };
}

/**
 * Walks up from `rowIdBefore` through its ancestor master rows and removes any
 * row retained via `rowKeyListedForCursor` once the cursor is no longer on or
 * under that row, closing any detail levels under each removed row.
 */
function removeRowsListedForCursor(state: DraftGridState, rowIdBefore: RowId): GridDraftTransition {
  const location = Cursor.locationOf(state.cursor);
  let next = state;
  const changes: GridChange[] = [];
  for (let rowId: RowId | null = rowIdBefore; rowId !== null; rowId = RowId.masterOf(RowId.levelPath(rowId))) {
    const path = RowId.levelPath(rowId);
    const rowsBefore = next.rowsByLevel.get(path);
    if (!rowsBefore || ListedRows.rowKeyListedForCursor(rowsBefore) !== RowId.rowKey(rowId)) continue;
    const isCursorOnOrUnderRow = location.at !== "none" && rowIdInLevelAtOrAbove(location.rowId, path) === rowId;
    if (isCursorOnOrUnderRow) continue;
    const { rows, change } = ListedRows.removeRowListedForCursor(rowsBefore, expandedRowsIn(next, path));
    if (change === null) continue;
    const replaced = replaceRows(next, path, rows, change);
    const reconciled = reconcileLevelsAfterRowsMoved(next, replaced.state, path, [rowId]);
    next = reconciled.state;
    for (const each of [...replaced.changes, ...reconciled.changes]) changes.push(each);
  }
  return { state: next, changes };
}

/** Commit directive used when a row update or collapse ends an open edit. Writes the last parsed value, or drops the edit if the last report is `"nothing"` or `"unparsed"`. */
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * Closes the open cell edit according to `end` (the single caller of
 * `Cursor.endEdit`). Does nothing if no edit is open, the cursor is not on a
 * cell, or `end.kind === "keep"`.
 *
 * On `"cancel"`, closes the edit without writing. On `"commit"`, resolves the
 * value from `end.value` (when defined, meaning the editor saved explicitly) or
 * from `edit.reported` (when `end.value` is `undefined`), skipping the write if
 * the resolved report is not `"value"`. Writes the edited cell via
 * `writeCellsIn` when the value differs from `edit.startValue` by `Object.is`.
 * When `end.value` is defined, also fills every other editable cell in a
 * single-column cell range whose value differs from `value` by `Object.is`
 * (even when the edited cell already matched `edit.startValue`). When
 * `end.value` is `undefined`, leaves other rows unchanged.
 */
function endOpenEdit(state: DraftGridState, end: EditEnd): GridDraftTransition {
  const edit = Cursor.editOf(state.cursor);
  const location = Cursor.locationOf(state.cursor);
  if (edit === null || location.at !== "cell" || end.kind === "keep") return { state, changes: [] };
  const ended = storeCursor(state, Cursor.endEdit(state.cursor));
  if (end.kind === "cancel") return ended;

  const isSavedByEditor = end.value !== undefined;
  const report: EditReport = isSavedByEditor ? { kind: "value", value: end.value } : edit.reported;
  if (report.kind !== "value") return ended;
  const { value } = report;
  const { rowId, colId } = location;
  const path = RowId.levelPath(rowId);
  const row = ListedRows.byId(rowsAt(state, path), rowId);
  if (!row) throw new Error("An edit is open on a row that is not listed");

  const cells: CellEdit[] = [];
  if (!Object.is(value, edit.startValue)) {
    cells.push({ rowKey: RowId.rowKey(rowId), colId, value, rowValues: row.values });
  }
  if (isSavedByEditor) {
    for (const filled of cellsFilledByEdit(state, rowId, value)) {
      cells.push({ rowKey: RowId.rowKey(filled.rowId), colId: filled.colId, value, rowValues: filled.rowValues });
    }
  }
  if (cells.length === 0) return ended;
  const written = writeCellsIn(ended.state, path, cells);
  return { state: written.state, changes: [...ended.changes, ...written.changes] };
}

/** Returns the other editable cells in a single-column cell range (excluding `editedRowId`) whose current value differs from `value` by `Object.is`. Returns `[]` if no range is active or the range spans multiple columns. */
function cellsFilledByEdit(state: DraftGridState, editedRowId: RowId, value: unknown): readonly CellInRange[] {
  const range = cellRangeOf(state);
  if (range === null || range.firstColId !== range.lastColId) return [];
  return editableCellsOfRange(state).filter((cell) => cell.rowId !== editedRowId && !Object.is(cell.value, value));
}

/** Stores `cursor` on `state` (keeping `state` unchanged by reference when `cursor === state.cursor`) and wraps its `CursorChange` entries as `"cursor"` `GridChange` entries. */
function storeCursor(state: DraftGridState, { cursor, changes }: CursorTransition): GridDraftTransition {
  return {
    state: cursor === state.cursor ? state : { ...state, cursor },
    changes: changes.map((change): GridChange => ({ kind: "cursor", change })),
  };
}

/** Walks up from `rowId` through ancestor master rows and returns the `RowId` whose level path equals `path`, or `undefined` if `path` is neither `rowId`'s level nor an ancestor level. */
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
