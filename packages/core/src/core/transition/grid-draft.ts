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
// (`refetch`, `setRowDetailsExpanded`). `with*` only builds a copy of a
// value with one part different, as a step of either.

import { DataSync, type SyncTransition } from "../data-sync";
import { ListedRows } from "../listed-rows";
import type { LevelsChange, LevelsTransition, OpenLevels } from "../open-levels";
import type { LevelId, RowsChange } from "../shared";
import type { DraftGridState, GridChange } from "./grid-state";

/** The drafted next state (before `effects` are recomputed) and every change recorded along the way. */
export type GridDraftResult = {
  readonly state: DraftGridState;
  readonly changes: readonly GridChange[];
};

export type GridDraft = {
  /** The drafted state so far. */
  current(): DraftGridState;
  /** Apply an `open-levels` transition and keep `rowsByLevel` and `sync` in step when levels open or close. A level opens with its first fetch out. */
  updateLevels(transitionLevels: (openLevels: OpenLevels) => LevelsTransition): void;
  /** Apply a `data-sync` transition for a level. */
  updateSync(levelId: LevelId, transitionSync: (sync: DataSync) => SyncTransition): void;
  /** Store updated rows for a level. */
  setRows(levelId: LevelId, rows: ListedRows, change: RowsChange): void;
  /** Record a change that did not come from one of the state slices (e.g. a host error). */
  recordChange(change: GridChange): void;
  /** Return the drafted state and recorded changes for `finalize`. */
  finish(): GridDraftResult;
};

/** Start drafting the next grid state from `initial`. */
export function createGridDraft(initial: DraftGridState): GridDraft {
  let state = initial;
  const changes: GridChange[] = [];

  return {
    current() {
      return state;
    },

    updateLevels(transitionLevels) {
      const [openLevels, levelChanges] = transitionLevels(state.openLevels);
      if (openLevels === state.openLevels) return;
      state = followOpenedAndClosed({ ...state, openLevels }, levelChanges);
      for (const change of levelChanges) changes.push({ kind: "levels", levelId: change.levelId, change });
    },

    updateSync(levelId, transitionSync) {
      const [sync, syncChanges] = transitionSync(state.sync);
      if (sync === state.sync) return;
      state = { ...state, sync };
      for (const change of syncChanges) changes.push({ kind: "sync", levelId, change });
    },

    setRows(levelId, rows, change) {
      state = { ...state, rowsByLevel: state.rowsByLevel.set(levelId, rows) };
      changes.push({ kind: "rows", levelId, change });
    },

    recordChange(change) {
      changes.push(change);
    },

    finish() {
      return { state, changes };
    },
  };
}

/** Gives each level that opened its rows and its first fetch, and forgets those of each level that closed. */
function followOpenedAndClosed(state: DraftGridState, levelChanges: readonly LevelsChange[]): DraftGridState {
  let { rowsByLevel, sync } = state;
  for (const change of levelChanges) {
    if (change.kind === "opened") {
      rowsByLevel = rowsByLevel.set(change.levelId, ListedRows.create(change.path));
      // Its "opened" change already names the level to all who follow changes.
      sync = DataSync.open(sync, change.levelId)[0];
    }
    if (change.kind === "closed") {
      rowsByLevel = rowsByLevel.delete(change.levelId);
      sync = DataSync.close(sync, change.levelId);
    }
  }
  return { ...state, rowsByLevel, sync };
}
