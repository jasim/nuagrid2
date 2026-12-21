// What each command does to the draft, once checked. Its references hold what
// it needs, so none checks or refuses: `parseInput` did that.

import { Cursor, type CursorLocation, type Placement } from "../cursor";
import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import type { CursorDestination, ExistingLevel, ExpandableRow } from "../requests";
import { Expansion, PMap, RowId } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
import type { DraftGridState, GridChange } from "./grid-state";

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
      cursor: Cursor.create(),
    },
    changes: [{ kind: "disposed", path: null }],
  };
}

/** Fetch a level's rows now, or once it is shown. */
export function refetch(state: DraftGridState, { path }: ExistingLevel): GridDraftResult {
  const draft = createGridDraft(state);
  draft.fetchWhenShown(path, (sync) => DataSync.refetch(sync, path));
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
  const detailsExpansion = Expansion.withAllExpanded(state.detailsExpansion, path, expanded);
  if (detailsExpansion === state.detailsExpansion) return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.setDetailsExpansion(detailsExpansion, path, "all");
  return draft.finish();
}

/**
 * Put the cursor where the command named, or nowhere with null. The one
 * place a command moves the cursor, and so the one caller of `Cursor.moveTo`
 * for a command: a press and `moveCursor` both come here, told apart by their
 * placement.
 */
export function moveCursor(state: DraftGridState, to: CursorDestination | null, placement: Placement): GridDraftResult {
  const location: CursorLocation =
    to === null ? { at: "none" } : to.colId === null ? { at: "row", rowId: to.rowId } : { at: "cell", rowId: to.rowId, colId: to.colId };
  const [cursor, changes] = Cursor.moveTo(state.cursor, location, placement);
  return {
    state: cursor === state.cursor ? state : { ...state, cursor },
    changes: changes.map((change): GridChange => ({ kind: "cursor", path: null, change })),
  };
}
