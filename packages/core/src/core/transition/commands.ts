// What each command does to the draft, once checked. Its references hold what
// it needs, so none checks or refuses: `parseInput` did that.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import type { ExistingLevel, ExpandableRow } from "../requests";
import { Expansion, PMap } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

/** End the grid. It drops all levels and rows so none of the host's data stays alive. */
export function dispose(state: DraftGridState): GridDraftResult {
  return {
    state: {
      ...state,
      life: "disposed",
      openLevels: OpenLevels.closeAll(state.openLevels),
      detailsExpansion: Expansion.create(false),
      rowsByLevel: PMap.empty(),
      sync: DataSync.NO_SYNC,
      cursor: { at: "none" },
    },
    changes: [{ kind: "disposed", path: null }],
  };
}

/** Fetch a level's rows now. */
export function refetch(state: DraftGridState, { path }: ExistingLevel): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateSync(path, (sync) => DataSync.refetch(sync, path));
  return draft.finish();
}

/** Show or hide the detail levels under a row, opening or closing them. */
export function setDetailsExpanded(
  state: DraftGridState,
  { rowId }: ExpandableRow,
  expanded: boolean,
): GridDraftResult {
  if (Expansion.isExpanded(state.detailsExpansion, rowId) === expanded) return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.setDetailsExpansion(Expansion.withExpanded(state.detailsExpansion, rowId, expanded), rowId);
  draft.updateLevels((openLevels) =>
    expanded ? OpenLevels.openDetails(openLevels, rowId) : OpenLevels.closeDetails(openLevels, rowId),
  );
  return draft.finish();
}
