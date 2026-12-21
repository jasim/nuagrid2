// What each command does to the draft, once checked. Its references hold what
// it needs, so none checks or refuses: `parseInput` did that.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import type { ExistingLevel, ExpandableRow } from "../requests";
import { Expansion, PMap, RowId } from "../shared";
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

/** Fetch a level's rows now, or once it is shown. */
export function refetch(state: DraftGridState, { path }: ExistingLevel): GridDraftResult {
  const draft = createGridDraft(state);
  const isShown = draft.isShown(path);
  draft.updateSync(path, (sync) => (isShown ? DataSync.refetch(sync, path) : DataSync.oweFetch(sync, path)));
  return draft.finish();
}

/** Expand or collapse a row. What that shows or hides, `settle` follows. */
export function setDetailsExpanded(
  state: DraftGridState,
  { rowId }: ExpandableRow,
  expanded: boolean,
): GridDraftResult {
  if (Expansion.isExpanded(state.detailsExpansion, rowId) === expanded) return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.setDetailsExpansion(Expansion.withExpanded(state.detailsExpansion, rowId, expanded), RowId.levelPath(rowId), [rowId]);
  return draft.finish();
}

/** Expand or collapse every row of a level, or of every level with null. What that shows or hides, `settle` follows. */
export function setAllDetailsExpanded(state: DraftGridState, level: ExistingLevel | null, expanded: boolean): GridDraftResult {
  const path = level?.path ?? null;
  const draft = createGridDraft(state);
  draft.setDetailsExpansion(Expansion.withAllExpanded(state.detailsExpansion, path, expanded), path, "all");
  return draft.finish();
}
