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
// The domain modules name their transitions by who decided them. Past tense
// records what the data source or the host reported (`rowsFetched`,
// `rowsFetchFailed`), and an imperative is what the grid does
// (`refetch`, `followRows`). `with*` only builds a copy of a
// value with one part different, as a step of either.

import { DataSync, type SyncTransition } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type LevelsChange, type RowQuestions } from "../open-levels";
import { Expansion, RowId, rowKindOf, type LevelPath, type RowsChange } from "../shared";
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
  followRows(path: LevelPath, rowIds: readonly RowId[] | "all"): void;
  /**
   * The one way an input asks for a level's fetch, so that a hidden level
   * never has one out: `fetchNow` when the level is shown, and otherwise the
   * level owes a fetch until it is.
   */
  fetchWhenShown(path: LevelPath, fetchNow: (sync: DataSync) => SyncTransition): void;
  /** Apply a `data-sync` transition for a level. */
  updateSync(path: LevelPath, transitionSync: (sync: DataSync) => SyncTransition): void;
  /** Store updated rows for a level. */
  setRows(path: LevelPath, rows: ListedRows, change: RowsChange): void;
  /** Store the expansion record after rows of the level at `path`, or of every level with null, were expanded or collapsed. */
  setDetailsExpansion(detailsExpansion: Expansion, path: LevelPath | null, rowIds: readonly RowId[] | "all"): void;
  /** Record a change that did not come from one of the state slices (e.g. a host error). */
  recordChange(change: GridChange): void;
  /** Return the drafted state and recorded changes for `finalize`. */
  finish(): GridDraftResult;
};

/** Start drafting the next grid state from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];

  /** Takes one step's next state and what it changed. */
  function take(step: GridDraftResult): void {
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
      take(levelsFollowingRows(state, path, rowIds));
    },

    updateSync(path, transitionSync) {
      take(syncFollowing(state, path, transitionSync));
    },

    fetchWhenShown(path, fetchNow) {
      take(syncFollowing(state, path, isShownIn(state, path) ? fetchNow : (sync) => DataSync.oweFetch(sync, path)));
    },

    setRows(path, rows, change) {
      state = { ...state, rowsByLevel: state.rowsByLevel.set(path, rows) };
      changes.push({ kind: "rows", path, change });
    },

    setDetailsExpansion(detailsExpansion, path, rowIds) {
      state = { ...state, detailsExpansion };
      changes.push({ kind: "detailsExpansion", path, rowIds });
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
function levelsFollowingRows(state: DraftGridState, path: LevelPath, rowIds: readonly RowId[] | "all"): GridDraftResult {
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
