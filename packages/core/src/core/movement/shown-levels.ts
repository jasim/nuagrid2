// Level visibility queries that combine `detailsExpansion` (from `Expansion`)
// and hidden-row state (from `ListedRows`) so `OpenLevels` and `ListedRows` do
// not import each other.

import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, RowId, type LevelPath } from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when `rowId` has its details expanded in `state.detailsExpansion` and is not hidden under a collapsed row in its own level. */
export function areDetailsShownUnder(state: DraftGridState, rowId: RowId): boolean {
  if (!Expansion.isExpanded(state.detailsExpansion, rowId)) return false;
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  return rows === undefined || !ListedRows.isHidden(rows, rowId);
}

/** Returns `true` when `path` is open in `state.openLevels` and every ancestor master row up to the root satisfies `areDetailsShownUnder`. */
export function isLevelShown(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, {
    areDetailsShownUnder: (rowId) => areDetailsShownUnder(state, rowId),
  });
}
