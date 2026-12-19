// What each command does to the draft, once checked. Its references hold what
// it needs, so none checks or refuses: `parseInput` did that.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import type { ExistingLevel, ExpandableRow } from "../requests";
import { PMap } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

/** End the grid. It drops all levels and rows so none of the host's data stays alive. */
export function dispose(state: DraftGridState): GridDraftResult {
  return {
    state: {
      ...state,
      life: "disposed",
      openLevels: OpenLevels.closeAll(state.openLevels),
      rowsByLevel: PMap.empty(),
      sync: DataSync.NO_SYNC,
      cursor: { at: "none" },
    },
    changes: [{ kind: "disposed", levelId: null }],
  };
}

/** Fetch a level's rows now. */
export function refetch(state: DraftGridState, { levelId }: ExistingLevel): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateSync(levelId, (sync) => DataSync.refetch(sync, levelId));
  return draft.finish();
}

/** Show or hide the detail levels under a row. */
export function setDetailsExpanded(
  state: DraftGridState,
  { levelId, rowId }: ExpandableRow,
  expanded: boolean,
): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateLevels((openLevels) => OpenLevels.setRowDetailsExpanded(openLevels, levelId, rowId, expanded));
  return draft.finish();
}
