// Command definitions, preconditions, and handlers.
//
// Each command has one handler named after its `do` tag. A handler owns its
// full narrative: resolve preconditions against the current state (returning a
// `GridRefusal` if the command cannot apply), then draft the state changes by
// stitching together pure transitions from the domain modules.

import { NO_SYNC, refetchRows } from "../data-sync";
import { displayedRow, displayedRows } from "../level-rows";
import {
  canExpandDetails,
  closeAllLevels,
  levelById,
  requestDataSourceLevelAgain,
  setRowDetailsExpanded,
  type OpenLevel,
} from "../levels";
import { PMap, type LevelId, type LevelRow, type RowId } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
import type { GridState } from "./grid-state";

export type GridCommand =
  /** Show or hide the detail levels under a row. Their rows are fetched when they are shown, each time. */
  | { readonly do: "setDetailsExpanded"; readonly levelId: LevelId; readonly rowId: RowId; readonly expanded: boolean }
  /** Fetch a level's rows again, as after a fetch that failed. The rows it has stay until the new ones come. */
  | { readonly do: "refetch"; readonly levelId: LevelId }
  /** End the grid. It lets go of its rows, and refuses every later command. */
  | { readonly do: "dispose" };

/** Why a command did not apply. */
export type GridRefusal =
  | { readonly why: "noSuchLevel" }
  | { readonly why: "noSuchRow" }
  /** The row has no detail levels to show. */
  | { readonly why: "notExpandable" }
  | { readonly why: "disposed" };

/** Route a command to its handler. Refuses everything once the grid is disposed. */
export function dispatchCommand(state: GridState, command: GridCommand): GridDraftResult | GridRefusal {
  if (state.life === "disposed") return { why: "disposed" };
  switch (command.do) {
    case "dispose":
      return dispose(state);
    case "refetch":
      return refetch(state, command);
    case "setDetailsExpanded":
      return setDetailsExpanded(state, command);
  }
}

// -- Precondition resolvers --

function resolveLevel(state: GridState, levelId: LevelId): OpenLevel | GridRefusal {
  return levelById(state.openLevels, levelId) ?? { why: "noSuchLevel" };
}

function resolveRow(state: GridState, level: OpenLevel, rowId: RowId): LevelRow | GridRefusal {
  return displayedRow(displayedRows(state.rowsByLevel.get(level.id)!), rowId) ?? { why: "noSuchRow" };
}

// -- Command handlers --

/** End the grid. It drops all levels and rows so none of the host's data stays alive. */
function dispose(state: GridState): GridDraftResult {
  return {
    state: {
      ...state,
      life: "disposed",
      openLevels: closeAllLevels(state.openLevels),
      rowsByLevel: PMap.empty(),
      sync: NO_SYNC,
      cursor: { at: "none" },
    },
    changes: [{ kind: "disposed" }],
  };
}

/** Fetch a level's rows now. If the data source failed to give its `DataSourceLevel`, ask for that again first. */
function refetch(
  state: GridState,
  command: Extract<GridCommand, { do: "refetch" }>,
): GridDraftResult | GridRefusal {
  const level = resolveLevel(state, command.levelId);
  if ("why" in level) return level;

  const draft = createGridDraft(state);
  if (level.dataSourceLevelStatus.status === "failed") {
    draft.updateLevels((openLevels) => requestDataSourceLevelAgain(openLevels, level.id));
  } else {
    draft.updateSync(level.id, (sync) => refetchRows(sync, level.path));
  }
  return draft.finish();
}

/** Show or hide the detail levels under a row. */
function setDetailsExpanded(
  state: GridState,
  command: Extract<GridCommand, { do: "setDetailsExpanded" }>,
): GridDraftResult | GridRefusal {
  const level = resolveLevel(state, command.levelId);
  if ("why" in level) return level;

  const row = resolveRow(state, level, command.rowId);
  if ("why" in row) return row;

  if (!canExpandDetails(state.openLevels, level.id, row)) return { why: "notExpandable" };

  const draft = createGridDraft(state);
  draft.updateLevels((openLevels) => setRowDetailsExpanded(openLevels, level.id, row.id, command.expanded));
  return draft.finish();
}
