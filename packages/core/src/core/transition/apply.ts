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
import type { Change, Parts } from "./grid-state";

/** The state so far, and what has changed on the way. */
export type Applied = {
  readonly parts: Parts;
  readonly changes: readonly Change[];
};

export function rowExpanded(parts: Parts, level: LevelId, row: RowId, expanded: boolean): Applied {
  return withLevels({ parts, changes: [] }, withRowExpanded(parts.levels, level, row, expanded));
}

/** Fetches a level's rows now. One that its adapter failed to give is asked for again first. */
export function refetched(parts: Parts, level: LevelInfo): Applied {
  if (level.adapter.is === "failed") return adapterAskedAgain(parts, level);
  return withSync({ parts, changes: [] }, level.id, fetchAgain(parts.sync, level.path));
}

/** The host says that a level's rows are not those that were fetched. */
export function changedOutside(parts: Parts, level: LevelInfo): Applied {
  if (level.adapter.is === "failed") return adapterAskedAgain(parts, level);
  return withSync({ parts, changes: [] }, level.id, rowsChangedOutside(parts.sync, level.path));
}

function adapterAskedAgain(parts: Parts, level: LevelInfo): Applied {
  return withLevels({ parts, changes: [] }, adapterWanted(parts.levels, level.id));
}

/** The adapter's side of a level is there, so its rows can be fetched. */
export function attached(parts: Parts, level: LevelInfo): Applied {
  if (level.adapter.is !== "pending") return { parts, changes: [] };
  const applied = withLevels({ parts, changes: [] }, adapterAttached(parts.levels, level.id));
  return withSync(applied, level.id, openSync(parts.sync, level.path));
}

export function notAttached(parts: Parts, level: LevelInfo, error: Error): Applied {
  return withLevels({ parts, changes: [] }, adapterFailed(parts.levels, level.id, error));
}

/** A level's fetch is over. Rows the grid cannot show fail it as much as an adapter that fails does. */
export function fetched(parts: Parts, level: LevelInfo, nodes: unknown): Applied {
  const edit = withNodes(parts.rows.get(level.id)!, level.path, nodes);
  if (!edit.ok) return notFetched(parts, level, edit.error);

  const landed = withSync({ parts, changes: [] }, level.id, fetchLanded(parts.sync, level.path));
  const { rows, change } = edit;
  if (change === null) return landed;
  const applied: Applied = {
    parts: { ...landed.parts, rows: parts.rows.set(level.id, rows) },
    changes: [...landed.changes, { from: "rows", level: level.id, change }],
  };
  return withLevels(
    applied,
    followRows(parts.levels, level.id, change, (id) => {
      const row = displayedRow(rows, id);
      return row !== undefined && canExpandDetails(parts.levels, level.id, row);
    }),
  );
}

export function notFetched(parts: Parts, level: LevelInfo, error: Error): Applied {
  return withSync({ parts, changes: [] }, level.id, fetchFailed(parts.sync, level.path, error));
}

/** The grid after its end. It has no levels, so it keeps none of the host's rows alive. */
export function disposed(parts: Parts): Applied {
  return {
    parts: {
      ...parts,
      life: "disposed",
      levels: withoutLevels(parts.levels),
      rows: PMap.empty(),
      sync: NO_SYNC,
      cursor: { at: "none" },
    },
    changes: [{ from: "disposed" }],
  };
}

/** Stores a change to what is fetched for a level. */
function withSync({ parts, changes }: Applied, level: LevelId, [sync, made]: SyncEdit): Applied {
  if (sync === parts.sync) return { parts, changes };
  return {
    parts: { ...parts, sync },
    changes: [...changes, ...made.map((change): Change => ({ from: "sync", level, change }))],
  };
}

/** Stores a change to which levels are open. A level that opens has no rows yet, and one that closes leaves nothing behind. */
function withLevels({ parts, changes }: Applied, [levels, made]: LevelsEdit): Applied {
  if (levels === parts.levels) return { parts, changes };
  let { rows, sync } = parts;
  for (const change of made) {
    if (change.what === "opened") rows = rows.set(change.level, NO_ROWS);
    if (change.what === "closed") {
      rows = rows.delete(change.level);
      sync = closeSync(sync, change.path);
    }
  }
  return {
    parts: { ...parts, levels, rows, sync },
    changes: [...changes, ...made.map((change): Change => ({ from: "levels", level: change.level, change }))],
  };
}
