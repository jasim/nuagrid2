// What an input does to the state: one function for each thing that can
// happen, each calling the modules it concerns. What follows in one module
// from a change in another is done here, by a call, in the function that
// stores the first change. Whether an input applies at all is settled before.

import {
  closeSync,
  fetchAgain,
  fetchFailed,
  fetchLanded,
  NO_SYNC,
  openSync,
  rowsChangedOutside,
  type SyncEdit,
} from "../data-sync";
import { displayedRow, NO_ROWS, withNodes } from "../level-rows";
import {
  adapterAttached,
  adapterFailed,
  adapterWanted,
  canExpandDetails,
  followRows,
  withoutLevels,
  withRowExpanded,
  type LevelInfo,
  type LevelsEdit,
} from "../levels";
import { PMap, type LevelId, type RowId } from "../shared";
import type { Change, StateWithoutEffects } from "./grid-state";

/** The state so far, and what has changed on the way. */
export type Applied = {
  readonly state: StateWithoutEffects;
  readonly changes: readonly Change[];
};

export function rowExpanded(state: StateWithoutEffects, level: LevelId, row: RowId, expanded: boolean): Applied {
  return withLevels({ state, changes: [] }, withRowExpanded(state.levels, level, row, expanded));
}

/** Fetches a level's rows now. One that its adapter failed to give is asked for again first. */
export function refetched(state: StateWithoutEffects, level: LevelInfo): Applied {
  if (level.adapter.is === "failed") return adapterAskedAgain(state, level);
  return withSync({ state, changes: [] }, level.id, fetchAgain(state.sync, level.path));
}

/** The host says that a level's rows are not those that were fetched. */
export function changedOutside(state: StateWithoutEffects, level: LevelInfo): Applied {
  if (level.adapter.is === "failed") return adapterAskedAgain(state, level);
  return withSync({ state, changes: [] }, level.id, rowsChangedOutside(state.sync, level.path));
}

function adapterAskedAgain(state: StateWithoutEffects, level: LevelInfo): Applied {
  return withLevels({ state, changes: [] }, adapterWanted(state.levels, level.id));
}

/** The adapter's side of a level is there, so its rows can be fetched. */
export function attached(state: StateWithoutEffects, level: LevelInfo): Applied {
  if (level.adapter.is !== "pending") return { state, changes: [] };
  const applied = withLevels({ state, changes: [] }, adapterAttached(state.levels, level.id));
  return withSync(applied, level.id, openSync(state.sync, level.path));
}

export function notAttached(state: StateWithoutEffects, level: LevelInfo, error: Error): Applied {
  return withLevels({ state, changes: [] }, adapterFailed(state.levels, level.id, error));
}

/** A level's fetch is over. Rows the grid cannot show fail it as much as an adapter that fails does. */
export function fetched(state: StateWithoutEffects, level: LevelInfo, nodes: unknown): Applied {
  const edit = withNodes(state.rows.get(level.id)!, level.path, nodes);
  if (!edit.ok) return notFetched(state, level, edit.error);

  const landed = withSync({ state, changes: [] }, level.id, fetchLanded(state.sync, level.path));
  const { rows, change } = edit;
  if (change === null) return landed;
  const applied: Applied = {
    state: { ...landed.state, rows: state.rows.set(level.id, rows) },
    changes: [...landed.changes, { from: "rows", level: level.id, change }],
  };
  return withLevels(
    applied,
    followRows(state.levels, level.id, change, (id) => {
      const row = displayedRow(rows, id);
      return row !== undefined && canExpandDetails(state.levels, level.id, row);
    }),
  );
}

export function notFetched(state: StateWithoutEffects, level: LevelInfo, error: Error): Applied {
  return withSync({ state, changes: [] }, level.id, fetchFailed(state.sync, level.path, error));
}

/** The grid after its end. It has no levels, so it keeps none of the host's rows alive. */
export function disposed(state: StateWithoutEffects): Applied {
  return {
    state: {
      ...state,
      life: "disposed",
      levels: withoutLevels(state.levels),
      rows: PMap.empty(),
      sync: NO_SYNC,
      cursor: { at: "none" },
    },
    changes: [{ from: "disposed" }],
  };
}

/** Stores a change to what is fetched for a level. */
function withSync({ state, changes }: Applied, level: LevelId, [sync, made]: SyncEdit): Applied {
  if (sync === state.sync) return { state, changes };
  return {
    state: { ...state, sync },
    changes: [...changes, ...made.map((change): Change => ({ from: "sync", level, change }))],
  };
}

/** Stores a change to which levels are open. A level that opens has no rows yet, and one that closes leaves nothing behind. */
function withLevels({ state, changes }: Applied, [levels, made]: LevelsEdit): Applied {
  if (levels === state.levels) return { state, changes };
  let { rows, sync } = state;
  for (const change of made) {
    if (change.what === "opened") rows = rows.set(change.level, NO_ROWS);
    if (change.what === "closed") {
      rows = rows.delete(change.level);
      sync = closeSync(sync, change.path);
    }
  }
  return {
    state: { ...state, levels, rows, sync },
    changes: [...changes, ...made.map((change): Change => ({ from: "levels", level: change.level, change }))],
  };
}
