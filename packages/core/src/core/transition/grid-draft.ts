// Local, step-by-step draft of the next `GridState` during one transition.
//
// Each command or effect-result handler creates a draft from the current state,
// stitches together pure transitions from the domain modules (`open-levels`,
// `listed-rows`, `data-sync`, ...), and calls `finish()` to hand
// `{ state, changes }` to `finalize`. Every step receives the latest slice so later steps can never
// read stale state, and cross-slice invariants (such as initializing or
// cleaning up a level's rows and sync when it opens or closes) live in one
// authoritative place.
//
// The cursor moves here, and only here: by a command, through `moveCursor`,
// and with what removes or hides its row. `setRows` and `setDetailsExpansion`
// are the only ways rows leave a list or are hidden, and each moves the cursor
// first, from the state as it was before the change. Such a move keeps focus
// where it is and scrolls nothing (`KEEP_FOCUS_AND_SCROLL`).
//
// An edit ends in one function, `endOpenEdit`: for an input that ends it, before
// the input is checked, and before the cursor is moved off a row that leaves or
// is hidden, or its row can no longer be edited. What was typed is then written
// though its row goes: writes outlive their rows and levels.
//
// A level is shown while every row above it is expanded. A stale list of a shown
// level always has a fetch out; one of a hidden level waits. Two places keep
// this, and no caller has to: `storeSync`, by which every `DataSync`
// transition is stored, fetches what the transition left stale in a shown level,
// and `setDetailsExpansion` does for the levels it shows. Hiding a level leaves
// its fetch out and keeps its rows.
//
// The rows of a level are read with its unsaved writes in them, and so its
// `ListedRows` has what `DataSync.pendingAt` says of the level. Two places keep
// this: `storeSync`, for each level whose writes changed, and the opening of a
// level, whose writes may be older than it.
//
// The domain modules name their transitions by who decided them. Past tense
// records what the data source or the host reported (`rowsFetched`,
// `rowsFetchFailed`), and an imperative is what the grid does
// (`markStale`, `followRows`). `with*` only builds a copy of a
// value with one part different, as a step of either.

import { Cursor, type CursorLocation, type CursorTransition, type EditReport, type Placement } from "../cursor";
import { DataSync, type SyncTransition } from "../data-sync";
import { ListedRows, type ListedRowsTransition } from "../listed-rows";
import { cursorLocationOnRow } from "../movement";
import { OpenLevels, type LevelsChange, type RowQuestions } from "../open-levels";
import type { EditEnd } from "../requests";
import {
  canHoldCursor,
  capabilitiesFor,
  Expansion,
  LevelPath,
  RowId,
  rowKindOf,
  type CellEditorStart,
  type PromiseId,
  type RowNode,
  type RowsChange,
  type SomeRows,
} from "../shared";
import type { DraftGridState, GridChange } from "./grid-state";

/** The drafted next state (before `effects` are recomputed) and every change recorded along the way. */
export type GridDraftTransition = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
  /** The promise made for the command, for its reply. */
  readonly promiseId?: PromiseId;
};

export type GridDraft = {
  /** The drafted state so far. */
  current(): DraftGridState;
  /**
   * Open and close detail levels under `rowIds` (or `"all"` rows) of `path` to
   * match the current rows and expansion state:
   * - Opens detail levels for rows that are expanded (only while `path` is shown),
   *   initializing each new level's empty `rowsByLevel` entry and its list in `sync`.
   * - Closes detail levels for rows that were removed or can no longer have details,
   *   removing their `rowsByLevel` and `sync` entries.
   *
   * Collapsed rows keep their already-open detail levels (hidden, not closed).
   */
  reconcileDetailLevels(path: LevelPath, rowIds: SomeRows<RowId>): void;
  /**
   * The one way an input puts a fetch out for a level that may be hidden: the
   * promise `promiseId` waits for its rows. A level that is not open yet opens
   * first, with the others under its row, each as a collapsed row's levels are:
   * hidden, and stale until it is shown.
   */
  refetchImmediate(path: LevelPath, promiseId: PromiseId): void;
  /** Store a `data-sync` transition, put its saves and pending writes into the rows, and fetch what it left stale in levels that are shown. */
  updateSync(transitionSync: (sync: DataSync) => SyncTransition): void;
  /**
   * Store updated rows for a level. If `rows` removes or disqualifies the
   * cursor's row (or an ancestor row above it), relocates the cursor first
   * using `Cursor.nextRowAfterRemoval`.
   */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /**
   * Stores a new `detailsExpansion` after rows of `path` (or every level when
   * `path` is `null`) were expanded or collapsed.
   *
   * If the change collapses an ancestor row above the cursor, moves the cursor up
   * to the outermost collapsed ancestor first, then reconciles open detail levels
   * and their fetches under the affected rows.
   */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /**
   * Put the cursor at `location`, which the caller has checked, treating the
   * DOM as `placement` says. A command's move and the moves made by the code
   * that removes or hides rows are both recorded by `moveCursorTo`, the only
   * caller of `Cursor.moveTo`.
   */
  moveCursor(location: CursorLocation, placement: Placement): void;
  /** Open an edit with a new id on the cursor's cell, which shows `startValue`. The caller has checked that the cell can be edited. */
  openEdit(start: CellEditorStart, startValue: unknown): void;
  /** Keep what the open editor holds. */
  reportEditValue(report: EditReport): void;
  /** End the open edit as `end` says. Does nothing when none is open. */
  endEdit(end: EditEnd): void;
  /** Record a change that did not come from one of the state slices (e.g. a host error). */
  recordChange(change: GridChange): void;
  /** Return the drafted state and recorded changes. */
  finish(): GridDraftTransition;
};

/** Start drafting the next grid state from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];

  /** Updates the draft's `state` and appends `step.changes`. */
  function advance(step: GridDraftTransition): void {
    state = step.state;
    changes.push(...step.changes);
  }

  return {
    current() {
      return state;
    },

    reconcileDetailLevels(path, rowIds) {
      advance(reconcileDetailLevelsForRows(state, path, rowIds));
    },

    updateSync(transitionSync) {
      advance(storeSync(state, transitionSync));
    },

    refetchImmediate(path, promiseId) {
      advance(openAndRefetch(state, path, promiseId));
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

    recordChange(change) {
      changes.push(change);
    },

    finish() {
      return { state, changes };
    },
  };
}

/** Whether the level at `path` is open and every row above it expanded in `state`. */
function isShownIn(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, expansionQuestionsOf(state));
}

/**
 * Runs a `DataSync` transition, stores the result and wraps its changes as
 * `GridChange`s. The one place a `DataSync` is stored, so that whatever left a
 * list stale, a level that is shown fetches it. A hidden level keeps the mark
 * until `reconcileLevelsAfterExpansion` shows it.
 *
 * The saves go into the rows before the pending writes do: a write that was
 * saved is then no longer pending, and its cell does not go back to the old
 * value in between. `renamed` is not followed, as no command makes a new row yet.
 */
function storeSync(state: DraftGridState, transitionSync: (sync: DataSync) => SyncTransition): GridDraftTransition {
  const { sync, saved, pendingChanged, stalePaths, changes: syncChanges } = transitionSync(state.sync);
  let next = sync === state.sync ? state : { ...state, sync };
  const changes = syncChanges.map((change): GridChange => ({
    kind: "sync",
    path: change.kind === "load" || change.kind === "requests" ? change.path : null,
    change,
  }));
  if (!DataSync.hasSameWrites(state.sync, sync)) changes.push({ kind: "writes", path: null });

  const updateRows = (path: LevelPath, update: (rows: ListedRows) => ListedRowsTransition) => {
    const { rows, change } = update(next.rowsByLevel.get(path)!);
    if (change === null) return;
    const replaced = replaceRows(next, path, rows, change);
    next = replaced.state;
    changes.push(...replaced.changes);
  };
  for (const each of saved) updateRows(each.path, (rows) => ListedRows.putSaved(rows, each));
  for (const path of new Set(pendingChanged.map((each) => each.path))) {
    const changedRowKeys = new Set(pendingChanged.flatMap((each) => (each.path === path ? [each.rowKey] : [])));
    updateRows(path, (rows) => ListedRows.replacePending(rows, DataSync.pendingAt(next.sync, path), changedRowKeys));
  }

  for (const path of stalePaths) {
    if (!isShownIn(next, path)) continue;
    const fetched = storeSync(next, (current) => DataSync.fetchStale(current, path));
    next = fetched.state;
    changes.push(...fetched.changes);
  }
  return { state: next, changes };
}

/**
 * Reconciles the detail levels under `rowIds` (or `"all"` rows) of `path`
 * against the level's current rows and expansion state.
 *
 * Delegates open/close decisions to `OpenLevels.followRows`, then initializes
 * `rowsByLevel` and `sync` for newly opened levels and removes them for closed
 * levels. The levels under `askedRowId` open whether or not they are shown.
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
 * Fetches the level at `path` for the promise `promiseId`. One that is not open
 * opens first, with the others under its row; the caller has checked that the
 * row can have it.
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

/** The expansion record's answer, as the levels ask it. */
function expansionQuestionsOf({ detailsExpansion }: DraftGridState) {
  return { isExpanded: (rowId: RowId) => Expansion.isExpanded(detailsExpansion, rowId) };
}

/** What the levels under the level at `path` ask of its `rows` and of the expansion record. */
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
      const node = ListedRows.nodeById(rows, rowId);
      return node !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, rowKindOf(node));
    },
  };
}

/**
 * Keeps `rowsByLevel` and `sync` aligned with levels that just opened or closed
 * in `OpenLevels`:
 * - Opened level: creates an empty `ListedRows` entry, with the writes it was left with when it closed, and
 *   opens it in `sync`, which fetches it if it is shown.
 * - Closed level: removes its `rowsByLevel` entry and closes it in `sync`.
 *
 * The changes are those of `sync` that the level changes do not already say.
 */
function updateRowsAndSyncForLevelChanges(
  state: DraftGridState,
  levelChanges: readonly LevelsChange[],
): GridDraftTransition {
  let next = state;
  const changes: GridChange[] = [];
  for (const { kind, path } of levelChanges) {
    if (kind === "opened") {
      const rows = ListedRows.create(path, DataSync.pendingAt(next.sync, path));
      next = { ...next, rowsByLevel: next.rowsByLevel.set(path, rows) };
      // Its sync changes are left out: the level's "opened" change already tells `finalize` to compute its fetch effect.
      next = storeSync(next, (sync) => DataSync.open(sync, path)).state;
    }
    if (kind === "closed") {
      const closed = storeSync(next, (sync) => DataSync.close(sync, path));
      next = { ...closed.state, rowsByLevel: closed.state.rowsByLevel.delete(path) };
      changes.push(...closed.changes);
    }
  }
  return { state: next, changes };
}

/**
 * Relocates the cursor if needed, then stores `rows` for the level at `path`.
 * `rows` were made before that, so when it saved an edit they do not have its
 * write yet.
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
  const withEditWritten =
    sync === state.sync || location.at === "none"
      ? rows
      : ListedRows.replacePending(rows, DataSync.pendingAt(sync, path), new Set([RowId.rowKey(location.rowId)])).rows;
  return {
    state: { ...relocated.state, rowsByLevel: rowsByLevel.set(path, withEditWritten) },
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
 * Updates detail levels and their fetches after `detailsExpansion` changed for
 * `rowIds` in `path` (or across every level when `path` is `null`).
 *
 * `before` is the state prior to the expansion change; `after` has the new
 * `detailsExpansion` (and any cursor relocation) already stored.
 *
 * What this does:
 * 1. Opens detail levels for newly expanded rows at `path` (if `path` is shown).
 * 2. Walks already-open descendant levels under the changed rows:
 *    - Hidden level (an ancestor is now collapsed): left as it is. A fetch that
 *      is out for it finishes, and its rows are kept.
 *    - Shown level (all ancestors are expanded): fetches it if it is stale, and
 *      reconciles its rows' detail levels if the level was previously hidden or
 *      its own expansion state changed.
 *
 * Performance: only touches the changed rows, the open levels beneath them, and
 * the rows of descendant levels that just became shown or whose expansion
 * changed. The rows of descendant levels that were already shown with unchanged
 * row expansions are not walked, because their detail levels are already open.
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
  // Every row of every level is every row of the root and of the levels under it.
  const changedPath = path ?? OpenLevels.rootPath(after.openLevels);
  draft.reconcileDetailLevels(changedPath, rowIds);
  // A level that opens during the walk is not in it, and need not be: its first fetch is out and it has no rows yet.
  for (const each of OpenLevels.under(draft.current().openLevels, changedPath, rowIds)) {
    if (!isShownIn(draft.current(), each)) continue;
    draft.updateSync((sync) => DataSync.fetchStale(sync, each));
    if (!isShownAsBefore(each)) draft.reconcileDetailLevels(each, "all");
  }
  return draft.finish();
}

/** Placement for automatic cursor relocations: does not steal focus from elsewhere and does not scroll. */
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
 * A row that stays, but of a kind that is not edited now, keeps the cursor and
 * ends the edit.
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
  const canStay = (node: RowNode) =>
    isOwnRow
      ? canHoldCursor(rowKindOf(node), location.at)
      : OpenLevels.canExpandDetails(state.openLevels, path, rowKindOf(node));
  const nextNode = ListedRows.nodeById(nextRows, affectedRowId);
  if (nextNode !== undefined && canStay(nextNode)) {
    const canStayEdited = !isOwnRow || capabilitiesFor(rowKindOf(nextNode)).editing !== "none";
    return canStayEdited ? { state, changes: [] } : endOpenEdit(state, COMMIT);
  }
  if (!isOwnRow && nextNode !== undefined && canHoldCursor(rowKindOf(nextNode), location.at)) {
    return relocateCursorTo(state, cursorLocationOnRow(state, affectedRowId));
  }

  const next = Cursor.nextRowAfterRemoval({
    rowCount: ListedRows.count(previousRows),
    removedRowIndex: ListedRows.positionOf(previousRows, affectedRowId),
    remainingRowIdAt(rowIndex) {
      const [row] = ListedRows.between(previousRows, rowIndex, rowIndex + 1);
      if (row === undefined) return undefined;
      const node = ListedRows.nodeById(nextRows, row.id);
      return node !== undefined && canHoldCursor(rowKindOf(node), location.at) ? row.id : undefined;
    },
  });
  if (next.kind === "row") {
    // In its own list the cursor keeps its column; in a list above, it enters that level's column.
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

/** Saves the open edit, then moves the cursor to `location` without taking focus or scrolling. */
function relocateCursorTo(state: DraftGridState, location: CursorLocation): GridDraftTransition {
  const ended = endOpenEdit(state, COMMIT);
  const moved = moveCursorTo(ended.state, location, KEEP_FOCUS_AND_SCROLL);
  return { state: moved.state, changes: [...ended.changes, ...moved.changes] };
}

/** `state` with the cursor put at `location`, and the cursor's changes. */
function moveCursorTo(state: DraftGridState, location: CursorLocation, placement: Placement): GridDraftTransition {
  return storeCursor(state, Cursor.moveTo(state.cursor, location, placement));
}

/** The end of an edit whose cell is taken away: what was typed is written. Text its column cannot parse is lost with the cell. */
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * The one function that ends an edit. A commit writes its value to the cell,
 * with the row as last listed, unless the value is the one the cell showed when
 * the edit opened.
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
  const node = rows && ListedRows.nodeById(rows, rowId);
  if (!node) throw new Error("An edit is open on a row that is not listed");
  const written = storeSync(ended.state, (sync) =>
    DataSync.write(sync, path, [{ rowKey: RowId.rowKey(rowId), colId, value: report.value, rowValues: node.values }]),
  );
  return { state: written.state, changes: [...ended.changes, ...written.changes] };
}

/** Stores what a `Cursor` transition made, the same `state` when the cursor is unchanged, and wraps its changes as `GridChange`s. */
function storeCursor(state: DraftGridState, { cursor, changes }: CursorTransition): GridDraftTransition {
  return {
    state: cursor === state.cursor ? state : { ...state, cursor },
    changes: changes.map((change): GridChange => ({ kind: "cursor", path: null, change })),
  };
}

/** Returns `rowId` if it belongs to `path`, its ancestor row in `path` if nested under it, or `undefined` if `path` is not on its ancestor chain. */
function rowInLevelAtOrAbove(rowId: RowId, path: LevelPath): RowId | undefined {
  for (let row: RowId | null = rowId; row !== null; row = RowId.masterOf(RowId.levelPath(row))) {
    if (RowId.levelPath(row) === path) return row;
  }
  return undefined;
}
