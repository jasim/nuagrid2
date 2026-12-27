// Which levels are shown, and so which rows the cursor can go to. Two facts of a
// row decide whether the levels under it are shown: its details are expanded, and
// no collapsed row hides it. Each is kept by its own module, and this is where the
// two are put together: whoever asks whether a level is shown asks here.

import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, RowId, type LevelPath } from "../shared";
import type { DraftGridState } from "../transition";

/** Whether the detail levels under `rowId` are shown for as long as the level it is in is. */
export function areDetailsShownUnder(state: DraftGridState, rowId: RowId): boolean {
  if (!Expansion.isExpanded(state.detailsExpansion, rowId)) return false;
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  return rows === undefined || !ListedRows.isHidden(rows, rowId);
}

/** Whether the level at `path` is open, and shown under every row above it. */
export function isLevelShown(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, {
    areDetailsShownUnder: (rowId) => areDetailsShownUnder(state, rowId),
  });
}
