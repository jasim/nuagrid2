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
// The domain modules name their transitions by who decided them. Past tense
// records what the data source or the host reported (`rowsFetched`,
// `rowsFetchFailed`), and an imperative is what the grid does
// (`refetch`, `followRows`). `with*` only builds a copy of a
// value with one part different, as a step of either.

import { Cursor, type CursorLocation, type Placement } from "../cursor";
import { DataSync, type SyncTransition } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type LevelsChange, type RowQuestions } from "../open-levels";
import { canHoldCursor, Expansion, LevelPath, RowId, rowKindOf, type ColId, type RowNode, type RowsChange, type SomeRows } from "../shared";
import type { DraftGridState, GridChange } from "./grid-state";

/** The drafted next state (before `effects` are recomputed) and every change recorded along the way. */
export type GridDraftResult = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
};

export type GridDraft = {
  /** The drafted state so far. */
  current(): DraftGridState;
  /** Whether the level at `path` is open and every row above it expanded, in the drafted state. */
  isShown(path: LevelPath): boolean;
  /**
   * Bring the levels under some rows of a level, or under "all" of them, in
   * step with those rows (`OpenLevels.followRows`), and keep `rowsByLevel` and
   * `sync` in step with the levels that open or close. A level opens with its
   * first fetch out.
   */
  followRows(path: LevelPath, rowIds: SomeRows<RowId>): void;
  /**
   * The one way an input asks for a level's fetch, so that a hidden level
   * never has one out: `fetchNow` when the level is shown, and otherwise the
   * level owes a fetch until it is.
   */
  fetchWhenShown(path: LevelPath, fetchNow: (sync: DataSync) => SyncTransition): void;
  /** Apply a `data-sync` transition for a level. */
  updateSync(path: LevelPath, transitionSync: (sync: DataSync) => SyncTransition): void;
  /**
   * Store updated rows for a level. If `rows` removes or disqualifies the
   * cursor's row (or an ancestor row above it), relocates the cursor first
   * using `Cursor.nextRowAfterRemoval`.
   */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /**
   * Store the expansion record after rows of `path` (or every level when
   * `path` is null) were expanded or collapsed. If this collapses an ancestor
   * row above the cursor, moves the cursor up to the outermost collapsed
   * ancestor first.
   */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: SomeRows<RowId>): void;
  /**
   * Put the cursor at `location`, which the caller has checked, treating the
   * DOM as `placement` says. A command's move and the moves made by the code
   * that removes or hides rows are both recorded by `moveCursorTo`, the only
   * caller of `Cursor.moveTo`.
   */
  moveCursor(location: CursorLocation, placement: Placement): void;
  /** Record a change that did not come from one of the state slices (e.g. a host error). */
  recordChange(change: GridChange): void;
  /** Return the drafted state and recorded changes for `finalize`. */
  finish(): GridDraftResult;
};

/** Start drafting the next grid state from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];

  /** Updates the draft's `state` and appends `step.changes`. */
  function advance(step: GridDraftResult): void {
    state = step.state;
    changes.push(...step.changes);
  }

  return {
    current() {
      return state;
    },

    isShown(path) {
      return isShownIn(state, path);
    },

    followRows(path, rowIds) {
      advance(levelsFollowingRows(state, path, rowIds));
    },

    updateSync(path, transitionSync) {
      advance(syncFollowing(state, path, transitionSync));
    },

    fetchWhenShown(path, fetchNow) {
      advance(syncFollowing(state, path, isShownIn(state, path) ? fetchNow : (sync) => DataSync.oweFetch(sync, path)));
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

    recordChange(change) {
      changes.push(change);
    },

    finish() {
      return { state, changes };
    },
  };
}

/** Whether the level at `path` is open and every row above it expanded in `state`. */
export function isShownIn(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, expansionQuestionsOf(state));
}

/** `state` after a `data-sync` transition for the level at `path`, and what changed. */
function syncFollowing(state: DraftGridState, path: LevelPath, transitionSync: (sync: DataSync) => SyncTransition): GridDraftResult {
  const [sync, syncChanges] = transitionSync(state.sync);
  if (sync === state.sync) return { state, changes: [] };
  return { state: { ...state, sync }, changes: syncChanges.map((change): GridChange => ({ kind: "sync", path, change })) };
}

/** `state` with the levels under some rows of the level at `path`, or under "all" of them, in step with those rows, and what changed. */
function levelsFollowingRows(state: DraftGridState, path: LevelPath, rowIds: SomeRows<RowId>): GridDraftResult {
  const rows = state.rowsByLevel.get(path);
  if (!rows) return { state, changes: [] };
  const [openLevels, levelChanges] = OpenLevels.followRows(state.openLevels, path, rowQuestionsOf(state, path, rows), rowIds);
  if (openLevels === state.openLevels) return { state, changes: [] };
  return {
    state: followOpenedAndClosed({ ...state, openLevels }, levelChanges),
    changes: levelChanges.map((change): GridChange => ({ kind: "levels", path: change.path, change })),
  };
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
      const candidates = rowIds === "all" ? Expansion.candidates(state.detailsExpansion, path, ListedRows.count(rows)) : rowIds;
      return ListedRows.idsAmong(rows, candidates).filter(isExpanded);
    },
    canExpandDetails(rowId) {
      const node = ListedRows.nodeById(rows, rowId);
      return node !== undefined && OpenLevels.canExpandDetails(state.openLevels, path, rowKindOf(node));
    },
  };
}

/**
 * Gives each level that opened its rows and its first fetch, and forgets those
 * of each level that closed, in the order they did: a level that closes and
 * opens again at a path in one input starts afresh.
 */
function followOpenedAndClosed(state: DraftGridState, levelChanges: readonly LevelsChange[]): DraftGridState {
  let { rowsByLevel, sync } = state;
  for (const change of levelChanges) {
    if (change.kind === "opened") {
      rowsByLevel = rowsByLevel.set(change.path, ListedRows.create(change.path));
      // Its "opened" change already names the level to all who follow changes.
      sync = DataSync.open(sync, change.path)[0];
    }
    if (change.kind === "closed") {
      rowsByLevel = rowsByLevel.delete(change.path);
      sync = DataSync.close(sync, change.path);
    }
  }
  return { ...state, rowsByLevel, sync };
}

/** Relocates the cursor if needed, then stores `rows` for the level at `path`. */
function replaceRows(state: DraftGridState, path: LevelPath, rows: ListedRows, change: RowsChange): GridDraftResult {
  const relocated = relocateCursorBeforeRowUpdate(state, path, rows);
  return {
    state: { ...relocated.state, rowsByLevel: relocated.state.rowsByLevel.set(path, rows) },
    changes: [...relocated.changes, { kind: "rows", path, change }],
  };
}

/** Relocates the cursor if any ancestor is collapsed, then stores `detailsExpansion`. */
function replaceDetailsExpansion(
  state: DraftGridState,
  detailsExpansion: Expansion,
  path: LevelPath | null,
  rowIds: SomeRows<RowId>,
): GridDraftResult {
  const relocated = relocateCursorFromCollapsedDetails(state, detailsExpansion);
  return {
    state: { ...relocated.state, detailsExpansion },
    changes: [...relocated.changes, { kind: "detailsExpansion", path, rowIds }],
  };
}

/** Placement for automatic cursor relocations: does not steal focus from elsewhere and does not scroll. */
const KEEP_FOCUS_AND_SCROLL: Placement = { focus: "keep", scroll: "keep" };

/**
 * If `detailsExpansion` collapses any ancestor row above the cursor, moves the
 * cursor up to the outermost collapsed ancestor (which stays in a shown level).
 * Returns no change if the cursor is unset or no ancestor was collapsed.
 */
function relocateCursorFromCollapsedDetails(state: DraftGridState, detailsExpansion: Expansion): GridDraftResult {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return { state, changes: [] };
  let outermostCollapsed: RowId | undefined;
  for (let master = RowId.masterOf(RowId.levelPath(location.rowId)); master !== null; master = RowId.masterOf(RowId.levelPath(master))) {
    if (!Expansion.isExpanded(detailsExpansion, master)) outermostCollapsed = master;
  }
  return outermostCollapsed === undefined
    ? { state, changes: [] }
    : relocateCursorTo(state, cursorLocationOnRow(state, location, outermostCollapsed));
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
 */
function relocateCursorBeforeRowUpdate(state: DraftGridState, path: LevelPath, nextRows: ListedRows): GridDraftResult {
  const location = Cursor.locationOf(state.cursor);
  if (location.at === "none") return { state, changes: [] };
  const affectedRowId = rowInLevelAtOrAbove(location.rowId, path);
  const previousRows = state.rowsByLevel.get(path);
  if (affectedRowId === undefined || previousRows === undefined) return { state, changes: [] };
  const isOwnRow = affectedRowId === location.rowId;
  const canStay = (node: RowNode) =>
    isOwnRow ? canHoldCursor(rowKindOf(node), location.at) : OpenLevels.canExpandDetails(state.openLevels, path, rowKindOf(node));
  const nextNode = ListedRows.nodeById(nextRows, affectedRowId);
  if (nextNode !== undefined && canStay(nextNode)) return { state, changes: [] };
  if (!isOwnRow && nextNode !== undefined && canHoldCursor(rowKindOf(nextNode), location.at)) {
    return relocateCursorTo(state, cursorLocationOnRow(state, location, affectedRowId));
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
    if (isOwnRow) return relocateCursorTo(state, location.at === "row" ? { at: "row", rowId: next.rowId } : { ...location, rowId: next.rowId });
    return relocateCursorTo(state, cursorLocationOnRow(state, location, next.rowId));
  }
  const master = RowId.masterOf(path);
  if (master === null) return relocateCursorTo(state, { at: "none" });
  return relocateCursorTo(state, cursorLocationOnRow(state, location, master));
}

/** Builds a `CursorLocation` on `targetRowId` in another level, preserving whole-row vs cell mode and choosing that level's column when on a cell. */
function cursorLocationOnRow(
  state: DraftGridState,
  currentLocation: Exclude<CursorLocation, { at: "none" }>,
  targetRowId: RowId,
): CursorLocation {
  if (currentLocation.at === "row") return { at: "row", rowId: targetRowId };
  const path = RowId.levelPath(targetRowId);
  const colId: ColId | undefined = Cursor.colIdForLevel(
    state.cursor,
    LevelPath.levelName(path),
    OpenLevels.columnsOf(state.openLevels, path),
  );
  return colId === undefined ? { at: "none" } : { at: "cell", rowId: targetRowId, colId };
}

/** Moves the cursor to `location` without taking focus or scrolling. */
function relocateCursorTo(state: DraftGridState, location: CursorLocation): GridDraftResult {
  return moveCursorTo(state, location, KEEP_FOCUS_AND_SCROLL);
}

/** `state` with the cursor put at `location`, the same `state` when the cursor is unchanged, and the cursor's changes. */
function moveCursorTo(state: DraftGridState, location: CursorLocation, placement: Placement): GridDraftResult {
  const [cursor, changes] = Cursor.moveTo(state.cursor, location, placement);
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

