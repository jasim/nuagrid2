// Step-by-step builder (`GridDraft`) for constructing the next `DraftGridState`
// and collecting `GridChange` entries during a single transition.
//
// `transition` creates one `GridDraft` from the current state, on which the
// command and effect-result handlers run domain module updates (`open-levels`,
// `listed-rows`, `data-sync`, `cursor`), and calls `finish()` to pass
// `{ state, changes }` to `finalize`.
// Each draft method reads the latest drafted state so later steps never read
// stale slices, and all cross-slice invariants are enforced inside this file:
//
// - Cursor movement: only `moveCursorTo` calls `Cursor.moveTo`. It runs for
//   explicit `moveCursor` calls and for automatic relocations inside `setRows`
//   and `setDetailsExpansion` (which relocate the cursor against the pre-change
//   state before removing or hiding its row, using `KEEP_FOCUS_AND_SCROLL`).
// - Leaving a new row: `moveCursorTo` also sends the new row that the cursor
//   leaves, if anything was typed in it, for whatever reason the cursor moves.
// - Ending an open edit: only `endOpenEdit` closes an edit. It runs before
//   `parseInput` when an input ends the edit, before the cursor relocates off a
//   removed or hidden row, and when a row update changes the edited row to a
//   non-editable kind. Any committed value is written to `DataSync` even if its
//   row is removed, because pending writes persist after their row or level
//   closes.
// - Fetching stale shown levels: a level is shown when every ancestor row above
//   it is expanded, and every stale shown level starts a fetch.
//   `storeSync` starts fetches for stale shown levels after any `DataSync`
//   update, and `setDetailsExpansion` starts fetches for stale levels that
//   become shown. Hidden levels keep their loaded rows and any in-flight fetch,
//   and do not start new fetches until they become shown.
// - Pending write overlay: each open level's `ListedRows` includes the pending
//   writes returned by `DataSync.pendingAt`. `storeSync` updates `ListedRows`
//   for levels whose pending writes changed, and
//   `updateRowsAndSyncForLevelChanges` applies existing pending writes when a
//   level opens.
// - Entry row: each open level that takes new rows lists an entry row, whose key
//   comes from `nextDraftNumber`. Only `writeCellsOf` writes cells, and writing
//   one of the entry row makes it a new row under the key it had, and gives the
//   level an entry row with another key, in one step.
// - Saved rows: `storeSync` moves the cursor to the id that a saved new row is
//   given before it lists the saved row, and opens or closes the detail levels of
//   a row that a save added or removed.
//
// Naming convention across the domain modules called here: past-tense functions
// record external results from the data source or host (`rowsFetched`,
// `rowsFetchFailed`), imperative functions perform grid actions (`markStale`,
// `followRows`), and `with*` functions return an updated copy of a value.

import { Cursor, type CursorLocation, type CursorTransition, type EditReport, type Placement } from "../cursor";
import { DataSync, type CellEdit, type RowRemoval, type SyncTransition } from "../data-sync";
import { ListedRows, type ListedRowsTransition } from "../listed-rows";
import { cursorLocationOnRow } from "../movement";
import { OpenLevels, type LevelsChange, type RowQuestions } from "../open-levels";
import type { EditEnd } from "../requests";
import {
  canHoldCursor,
  capabilitiesFor,
  createDraftKey,
  Expansion,
  LevelPath,
  PMap,
  RowId,
  type CellEditorStart,
  type DraftRow,
  type PromiseId,
  type RowKey,
  type RowKind,
  type RowsChange,
  type SomeRows,
} from "../shared";
import type { DraftGridState, GridChange } from "./grid-state";

/** Drafted next state (before `finalize` recomputes `effects`) and all `GridChange` entries recorded so far. */
export type GridDraftTransition = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
};

/** The ids a command was given for what it started, which its `GridReply` hands to the caller. */
export type ReplyIds = {
  /** Of `refetchImmediate` and `submitDraft`: the promise that says how the fetch or the save ended. */
  readonly promiseId?: PromiseId;
  /** Of `removeRows`: the promise of each row's remove, in the order the rows were named, each once. */
  readonly promiseIds?: readonly PromiseId[];
  /** Of `addDraft`: the new row. */
  readonly rowId?: RowId;
};

export type GridDraft = {
  /** Returns the latest drafted state. */
  current(): DraftGridState;
  /**
   * Opens and closes detail levels under `rowIds` (or `"all"` rows) of `path`
   * based on the current rows and `detailsExpansion`:
   * - Opens detail levels for expanded rows (only while `path` is shown),
   *   creating each level's `rowsByLevel` entry (with any existing pending
   *   writes) and opening it in `sync`.
   * - Closes detail levels for rows that were removed or can no longer expand
   *   details, deleting their `rowsByLevel` entries and closing them in `sync`.
   *
   * Collapsed rows keep their already-open detail levels open in a hidden state.
   */
  reconcileDetailLevels(path: LevelPath, rowIds: SomeRows<RowId>): void;
  /**
   * Allocates a new `PromiseId`, which `finish` returns, and starts an immediate
   * fetch for `path` tracked by it, even if `path` is hidden. If `path` is not
   * open yet, opens it first along with the other sibling detail levels under
   * its master row (those sibling levels stay hidden and stale until shown).
   */
  refetchImmediate(path: LevelPath): void;
  /** Opens the root level, which stays open until the grid is disposed, and starts its fetch. */
  openRoot(): void;
  /**
   * Writes the pre-validated `cells` of rows in `path`. When one is in the entry
   * row, that row becomes a new row, not sent yet, and the level lists another
   * entry row below it.
   */
  writeCells(path: LevelPath, cells: readonly CellEdit[]): void;
  /** Adds a new row with `values` to `path`, not sent yet. `finish` returns its `rowId`. */
  addDraft(path: LevelPath, values: DraftRow["values"]): void;
  /** Sends the new row `rowKey` of `path`, which must not be being saved. `finish` returns the `promiseId` of its save. */
  submitDraft(path: LevelPath, rowKey: RowKey): void;
  /** Removes `rows` from `path`, none of them twice or being saved. `finish` returns the `promiseIds` of the removes, one for each row. */
  removeRows(path: LevelPath, rows: readonly RowRemoval[]): void;
  /** Runs `transitionSync`, stores the resulting `DataSync`, applies its confirmed saves and pending writes to `rowsByLevel`, and starts fetches for any stale shown levels. */
  updateSync(transitionSync: (sync: DataSync) => SyncTransition): void;
  /**
   * Stores updated `rows` for `path`. If `rows` removes or disqualifies the
   * cursor's row or an ancestor row above it, relocates the cursor first using
   * `Cursor.nextRowAfterRemoval` (and commits any open edit on the affected row).
   */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /**
   * Stores a new `detailsExpansion` for `rowIds` in `path` (or every level when
   * `path` is `null`). If the change collapses an ancestor row above the cursor,
   * moves the cursor up to the outermost collapsed ancestor first, then
   * reconciles open detail levels and fetches under the affected rows.
   */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /**
   * Moves the cursor to a pre-validated `location` with the given DOM
   * `placement` (focus and scroll behavior). Delegates to `moveCursorTo`, the
   * only caller of `Cursor.moveTo`.
   */
  moveCursor(location: CursorLocation, placement: Placement): void;
  /** Allocates a new edit ID and opens an editor on the cursor's current cell with `start` and `startValue` (the caller must validate editability first). */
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
  /** Appends a `GridChange` that is not produced by a state slice update (for example, `hostError`). */
  recordChange(change: GridChange): void;
  /** Returns the final drafted state, all recorded `GridChange` entries, and the ids that a command was given. */
  finish(): GridDraftTransition & { readonly replyIds: ReplyIds };
};

/** Creates a `GridDraft` starting from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];
  let replyIds: ReplyIds = {};

  /** Replaces the draft's `state` with `step.state` and appends `step.changes`. */
  function advance(step: GridDraftTransition): void {
    state = step.state;
    // A loop, since `push(...step.changes)` passes each change as an argument, which overflows the stack
    // when there are very many: expanding every row records one or more for each level it opens.
    for (const change of step.changes) changes.push(change);
  }

  return {
    current() {
      return state;
    },

    reconcileDetailLevels(path, rowIds) {
      advance(reconcileDetailLevelsForRows(state, path, rowIds));
    },

    openRoot() {
      advance({ state: openRowsAndSync(state, OpenLevels.rootPath(state.openLevels)), changes: [] });
    },

    writeCells(path, cells) {
      advance(writeCellsOf(state, path, cells));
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

    refetchImmediate(path) {
      const promiseId = state.nextPromiseId;
      replyIds = { promiseId };
      advance(openAndRefetch({ ...state, nextPromiseId: promiseId + 1 }, path, promiseId));
    },

    setRows(path, rows, change) {
      advance(replaceRows(state, path, rows, change));
    },

    setDetailsExpansion(detailsExpansion, path, rowIds) {
      advance(replaceDetailsExpansion(state, detailsExpansion, path, rowIds));
    },

    moveCursor(location, placement) {
      advance(moveCursorTo(state, location, placement));
    },

    openEdit(start, startValue) {
      const editId = state.nextEditId;
      advance(
        storeCursor({ ...state, nextEditId: editId + 1 }, Cursor.openEdit(state.cursor, editId, start, startValue)),
      );
    },

    reportEditValue(report) {
      advance(storeCursor(state, Cursor.reportValue(state.cursor, report)));
    },

    endEdit(end) {
      advance(endOpenEdit(state, end));
    },

    dispose() {
      advance(storeSync(state, (sync) => DataSync.dispose(sync)));
      advance({
        state: {
          ...state,
          life: "disposed",
          openLevels: OpenLevels.closeAll(state.openLevels),
          detailsExpansion: Expansion.create(false),
          rowsByLevel: PMap.empty(),
          cursor: Cursor.create(),
        },
        changes: [{ kind: "disposed" }],
      });
    },

    recordChange(change) {
      changes.push(change);
    },

    finish() {
      return { state, changes, replyIds };
    },
  };
}

/** Returns true when `path` is open and every ancestor row above it is expanded in `state`. */
function isShownIn(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, expansionQuestionsOf(state));
}

/**
 * Runs `transitionSync`, stores the next `DataSync`, and wraps its changes as
 * `GridChange` entries. Because every `DataSync` update goes through this
 * function, any stale shown level starts a fetch here, while hidden levels
 * stay marked stale until `reconcileLevelsAfterExpansion` runs when they
 * become shown.
 *
 * Confirmed saves are applied to `rowsByLevel` before pending writes are
 * refreshed, so a saved cell never briefly reverts to its pre-write value.
 * In between, a saved new row is listed under both its ids, and a cursor on it
 * takes the new one, so it is on the row all along. If the data source's filter
 * leaves the saved row out, the cursor keeps the old id, and moves to the nearest
 * row when that one goes, as off any row that leaves.
 * The levels under a row that a save removed close, and those under a saved new
 * row open if it is expanded, as after a fetch that has the same news.
 */
function storeSync(state: DraftGridState, transitionSync: (sync: DataSync) => SyncTransition): GridDraftTransition {
  const { sync, saved, renamed, pendingChanged, stalePaths, changes: syncChanges } = transitionSync(state.sync);
  let next = sync === state.sync ? state : { ...state, sync };
  const changes = syncChanges.map((change): GridChange => ({ kind: "sync", change }));
  if (!DataSync.hasSameWrites(state.sync, sync)) changes.push({ kind: "writes" });

  const advance = (step: GridDraftTransition) => {
    next = step.state;
    for (const change of step.changes) changes.push(change);
  };
  const updateRows = (path: LevelPath, update: (rows: ListedRows) => ListedRowsTransition) => {
    const { rows, change } = update(next.rowsByLevel.get(path)!);
    if (change !== null) advance(replaceRows(next, path, rows, change));
  };
  for (const each of saved) {
    updateRows(each.path, (rows) => ListedRows.putSaved(rows, each));
    if (each.kind === "insert" || each.kind === "remove") {
      const rowKey = each.kind === "insert" ? each.node.rowKey : each.rowKey;
      advance(reconcileDetailLevelsForRows(next, each.path, [RowId.createForEntity(each.path, rowKey)]));
    }
  }
  for (const { path, rowIdBefore, rowIdAfter } of renamed) {
    const rows = next.rowsByLevel.get(path);
    if (rows && ListedRows.byId(rows, rowIdAfter))
      advance(storeCursor(next, Cursor.renameRow(next.cursor, rowIdBefore, rowIdAfter)));
  }
  for (const path of new Set(pendingChanged.map((each) => each.path))) {
    const changedRowKeys = new Set(pendingChanged.flatMap((each) => (each.path === path ? [each.rowKey] : [])));
    updateRows(path, (rows) => ListedRows.replacePending(rows, DataSync.pendingAt(next.sync, path), changedRowKeys));
  }

  for (const path of stalePaths) {
    if (!isShownIn(next, path)) continue;
    advance(storeSync(next, (current) => DataSync.fetchStale(current, path)));
  }
  return { state: next, changes };
}

/**
 * Reconciles the detail levels under `rowIds` (or `"all"` rows) of `path`
 * against the level's current rows and expansion state.
 *
 * Delegates open/close decisions to `OpenLevels.followRows`, then initializes
 * `rowsByLevel` and `sync` for newly opened levels and removes those entries
 * for closed levels. If `askedRowId` is set, detail levels under `askedRowId`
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

/** Builds the expansion lookup callback passed to `OpenLevels`. */
function expansionQuestionsOf({ detailsExpansion }: DraftGridState) {
  return { isExpanded: (rowId: RowId) => Expansion.isExpanded(detailsExpansion, rowId) };
}

/** Builds the `RowQuestions` callbacks that `OpenLevels.followRows` uses to inspect `rows` and `detailsExpansion` at `path`. */
function rowQuestionsOf(state: DraftGridState, path: LevelPath, rows: ListedRows): RowQuestions {
  const { isExpanded } = expansionQuestionsOf(state);
  return {
    isExpanded,
    expandedAmong(rowIds) {
      const candidates =
        rowIds === "all" ? Expansion.candidates(state.detailsExpansion, path, ListedRows.count(rows)) : rowIds;
      return ListedRows.idsAmong(rows, candidates).filter(isExpanded);
    },
    canExpandDetails(rowId) {
      const row = ListedRows.byId(rows, rowId);
      return row !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, row.kind);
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
 * Creates an empty `ListedRows` entry for `path`, which has just opened in
 * `OpenLevels`, with any existing pending writes from `sync` and, if the level
 * takes new rows, the key of its first entry row. Then opens the level in `sync`,
 * which starts a fetch if the level is shown.
 */
function openRowsAndSync(state: DraftGridState, path: LevelPath): DraftGridState {
  const takesNewRows =
    OpenLevels.canCreateDrafts(state.openLevels, path) && state.writableLevelNames.includes(LevelPath.levelName(path));
  const pending = DataSync.pendingAt(state.sync, path);
  const rows = ListedRows.create(path, pending, takesNewRows ? createDraftKey(state.nextDraftNumber) : null);
  const opened = {
    ...state,
    rowsByLevel: state.rowsByLevel.set(path, rows),
    nextDraftNumber: state.nextDraftNumber + (takesNewRows ? 1 : 0),
  };
  return storeSync(opened, (sync) => DataSync.open(sync, path)).state;
}

/**
 * The one step that writes cells. A cell of the level's entry row makes that row
 * a new row first, under the key it has, so that its id stays and a cursor on it
 * stays with it. The level then lists an entry row under the next key.
 */
function writeCellsOf(state: DraftGridState, path: LevelPath, cells: readonly CellEdit[]): GridDraftTransition {
  const draft = createGridDraft(state);
  const rows = state.rowsByLevel.get(path);
  const entryRowKey = rows ? ListedRows.entryRowKey(rows) : null;
  const isEntryRowWritten = entryRowKey !== null && cells.some(({ rowKey }) => rowKey === entryRowKey);
  if (isEntryRowWritten) draft.updateSync((sync) => DataSync.addDraft(sync, path, { rowKey: entryRowKey, values: {} }));
  draft.updateSync((sync) => DataSync.write(sync, path, cells));
  if (!isEntryRowWritten) return draft.finish();

  const written = draft.finish();
  const draftNumber = written.state.nextDraftNumber;
  const listed = ListedRows.setEntryRowKey(written.state.rowsByLevel.get(path)!, createDraftKey(draftNumber));
  return {
    state: {
      ...written.state,
      rowsByLevel: written.state.rowsByLevel.set(path, listed.rows),
      nextDraftNumber: draftNumber + 1,
    },
    changes: listed.change ? [...written.changes, { kind: "rows", path, change: listed.change }] : written.changes,
  };
}

/**
 * Relocates the cursor if `rows` invalidates its location, then stores `rows`
 * for `path`. If relocating the cursor committed an open edit or sent the new row
 * it left, overlays that pending write onto `rows`, which was built before.
 * That edit is never in the entry row of `path`, which would then have another
 * key too: an entry row stays listed for as long as its level is open, so only a
 * change to the rows above its level takes a cursor off it.
 */
function replaceRows(
  state: DraftGridState,
  path: LevelPath,
  rows: ListedRows,
  change: RowsChange,
): GridDraftTransition {
  const relocated = relocateCursorBeforeRowUpdate(state, path, rows);
  const { sync, rowsByLevel } = relocated.state;
  const location = Cursor.locationOf(state.cursor);
  const withRowWritten =
    sync === state.sync || location.at === "none"
      ? rows
      : ListedRows.replacePending(rows, DataSync.pendingAt(sync, path), new Set([RowId.rowKey(location.rowId)])).rows;
  return {
    state: { ...relocated.state, rowsByLevel: rowsByLevel.set(path, withRowWritten) },
    changes: [...relocated.changes, { kind: "rows", path, change }],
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

/**
 * Opens detail levels and starts fetches after `detailsExpansion` changed for
 * `rowIds` in `path` (or across every level when `path` is `null`). `before`
 * is the state prior to the expansion change, and `after` already stores the
 * new `detailsExpansion` and any cursor relocation.
 *
 * First opens detail levels for newly expanded rows in `path` (if `path` is
 * shown), then walks already-open descendant levels under the changed rows:
 * - Hidden level (an ancestor is collapsed): left unchanged, so any in-flight
 *   fetch finishes and loaded rows remain cached.
 * - Shown level (all ancestors are expanded): starts a fetch if stale, and
 *   reconciles its rows' detail levels if the level was previously hidden or
 *   its own expansion settings changed.
 *
 * Descendant levels that were already shown with unchanged expansion settings
 * skip row reconciliation because their detail levels are already open, so
 * work stays proportional to the changed rows and newly shown levels.
 */
function reconcileLevelsAfterExpansion(
  before: DraftGridState,
  after: DraftGridState,
  path: LevelPath | null,
  rowIds: SomeRows<RowId>,
): GridDraftTransition {
  const isShownAsBefore = (each: LevelPath) =>
    isShownIn(before, each) && Expansion.isAlikeForList(before.detailsExpansion, after.detailsExpansion, each);

  const draft = createGridDraft(after);
  // When `path` is `null`, starting from the root covers all rows of the root and every open descendant level.
  const changedPath = path ?? OpenLevels.rootPath(after.openLevels);
  draft.reconcileDetailLevels(changedPath, rowIds);
  // Levels opened during this loop are skipped because their initial fetch already started and they have no loaded rows yet.
  for (const each of OpenLevels.under(draft.current().openLevels, changedPath, rowIds)) {
    if (!isShownIn(draft.current(), each)) continue;
    draft.updateSync((sync) => DataSync.fetchStale(sync, each));
    if (!isShownAsBefore(each)) draft.reconcileDetailLevels(each, "all");
  }
  return draft.finish();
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
 * Relocates the cursor before `nextRows` replaces the rows of `path`, if the
 * update invalidates the cursor's current location:
 * - Cursor's own row is in `path` and is removed (or can no longer hold the
 *   cursor): moves to the nearest remaining row in `path` (keeping its column),
 *   or up to `path`'s master row (or `"none"` at the root).
 * - An ancestor row of the cursor is in `path` and is removed (or can no longer
 *   expand details): moves onto that ancestor if it is still listed and can hold
 *   the cursor, otherwise relocates to the nearest remaining row in `path` or
 *   up to `path`'s master row.
 *
 * If the cursor's own row remains listed and can still hold the cursor, but its
 * new row kind is non-editable, the cursor stays and any open edit is committed.
 */
function relocateCursorBeforeRowUpdate(
  state: DraftGridState,
  path: LevelPath,
  nextRows: ListedRows,
): GridDraftTransition {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return { state, changes: [] };
  const affectedRowId = rowInLevelAtOrAbove(location.rowId, path);
  const previousRows = state.rowsByLevel.get(path);
  if (affectedRowId === undefined || previousRows === undefined) return { state, changes: [] };
  const isOwnRow = affectedRowId === location.rowId;
  const canStay = (kind: RowKind) =>
    isOwnRow ? canHoldCursor(kind, location.at) : OpenLevels.canExpandDetails(state.openLevels, path, kind);
  const nextRow = ListedRows.byId(nextRows, affectedRowId);
  if (nextRow !== undefined && canStay(nextRow.kind)) {
    const canStayEdited = !isOwnRow || capabilitiesFor(nextRow.kind).editing !== "none";
    return canStayEdited ? { state, changes: [] } : endOpenEdit(state, COMMIT);
  }
  if (!isOwnRow && nextRow !== undefined && canHoldCursor(nextRow.kind, location.at)) {
    return relocateCursorTo(state, cursorLocationOnRow(state, affectedRowId));
  }

  const next = Cursor.nextRowAfterRemoval({
    rowCount: ListedRows.count(previousRows),
    removedRowIndex: ListedRows.positionOf(previousRows, affectedRowId),
    remainingRowIdAt(rowIndex) {
      const [row] = ListedRows.between(previousRows, rowIndex, rowIndex + 1);
      if (row === undefined) return undefined;
      const remaining = ListedRows.byId(nextRows, row.id);
      return remaining !== undefined && canHoldCursor(remaining.kind, location.at) ? row.id : undefined;
    },
  });
  if (next.kind === "row") {
    // Moving within the cursor's own level keeps the current column, while moving to an ancestor level uses that level's remembered column.
    if (isOwnRow)
      return relocateCursorTo(
        state,
        location.at === "row" ? { at: "row", rowId: next.rowId } : { ...location, rowId: next.rowId },
      );
    return relocateCursorTo(state, cursorLocationOnRow(state, next.rowId));
  }
  const masterRowId = RowId.masterOf(path);
  if (masterRowId === null) return relocateCursorTo(state, { at: "none" });
  return relocateCursorTo(state, cursorLocationOnRow(state, masterRowId));
}

/** Commits any open edit, then moves the cursor to `location` with `KEEP_FOCUS_AND_SCROLL`. */
function relocateCursorTo(state: DraftGridState, location: CursorLocation): GridDraftTransition {
  const ended = endOpenEdit(state, COMMIT);
  const moved = moveCursorTo(ended.state, location, KEEP_FOCUS_AND_SCROLL);
  return { state: moved.state, changes: [...ended.changes, ...moved.changes] };
}

/**
 * Moves the cursor to `location` with `placement` via `Cursor.moveTo`. A new row
 * it leaves for another row, or for nowhere, is sent if a cell of it was written:
 * `DataSync.leaveDraft` does nothing for any other row, the entry row among them.
 */
function moveCursorTo(state: DraftGridState, location: CursorLocation, placement: Placement): GridDraftTransition {
  const from = Cursor.locationOf(state.cursor);
  const moved = storeCursor(state, Cursor.moveTo(state.cursor, location, placement));
  if (from.at === "none" || (location.at !== "none" && location.rowId === from.rowId)) return moved;
  const { rowId } = from;
  const left = storeSync(moved.state, (sync) => DataSync.leaveDraft(sync, RowId.levelPath(rowId), RowId.rowKey(rowId)));
  return { state: left.state, changes: [...moved.changes, ...left.changes] };
}

/** Commit directive used when a row removal or hide ends an open edit. Writes the last parsed value, or drops the text if the last report is `"unparsed"`. */
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * Closes the open edit according to `end` (the only function that calls
 * `Cursor.endEdit`). On `"commit"`, writes `end.value` (or the editor's last
 * reported value when `end.value` is `undefined`) to `DataSync` using the
 * row's current values, skipping the write if the value is `"unparsed"` or
 * equals `edit.startValue` via `Object.is`.
 */
function endOpenEdit(state: DraftGridState, end: EditEnd): GridDraftTransition {
  const edit = Cursor.editOf(state.cursor);
  const location = Cursor.locationOf(state.cursor);
  if (edit === null || location.at !== "cell" || end.kind === "keep") return { state, changes: [] };
  const ended = storeCursor(state, Cursor.endEdit(state.cursor));
  if (end.kind === "cancel") return ended;

  const report: EditReport = end.value === undefined ? edit.reported : { kind: "value", value: end.value };
  if (report.kind !== "value" || Object.is(report.value, edit.startValue)) return ended;
  const { rowId, colId } = location;
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, rowId);
  if (!row) throw new Error("An edit is open on a row that is not listed");
  const written = writeCellsOf(ended.state, path, [
    { rowKey: RowId.rowKey(rowId), colId, value: report.value, rowValues: row.values },
  ]);
  return { state: written.state, changes: [...ended.changes, ...written.changes] };
}

/** Stores the next `cursor` (returning `state` unchanged if the reference matches) and wraps its `CursorChange` entries as `GridChange` entries. */
function storeCursor(state: DraftGridState, { cursor, changes }: CursorTransition): GridDraftTransition {
  return {
    state: cursor === state.cursor ? state : { ...state, cursor },
    changes: changes.map((change): GridChange => ({ kind: "cursor", change })),
  };
}

/** Returns `rowId` if it is in `path`, its ancestor row in `path` if nested under it, or `undefined` if `path` is not an ancestor of `rowId`. */
function rowInLevelAtOrAbove(rowId: RowId, path: LevelPath): RowId | undefined {
  for (let row: RowId | null = rowId; row !== null; row = RowId.masterOf(RowId.levelPath(row))) {
    if (RowId.levelPath(row) === path) return row;
  }
  return undefined;
}
