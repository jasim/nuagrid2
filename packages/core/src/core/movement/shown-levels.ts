// Two questions about a level, each answered by a walk up the master rows above
// it:
// - `isLevelShown`: is each of them expanded and listed? The cursor's moves and
//   the refusal `levelHidden` ask this.
// - `isLevelMounted`: is each of them mounted as well? The opening of levels and
//   the fetch of a stale one ask this. In a grid that mounts every row the two
//   answers are the same.
//
// They are apart so that a command on a row the user has scrolled past is not
// refused. They combine `detailsExpansion`, `OpenLevels` and `ListedRows`, which
// do not import each other.

import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, RowId, type LevelPath } from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when `rowId` has its details expanded in `state.detailsExpansion` and is not hidden under a collapsed row in its own level. */
function areDetailsShownUnder(state: DraftGridState, rowId: RowId): boolean {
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

/** Returns `true` when `rowId` is listed at a mounted position of its own level, which must be open. Does not ask whether that level is mounted. */
export function isRowMounted(state: DraftGridState, rowId: RowId): boolean {
  const path = RowId.levelPath(rowId);
  const mountedRows = OpenLevels.mountedRowsOf(state.openLevels, path);
  if (mountedRows === "all") return true;
  const rows = state.rowsByLevel.get(path);
  const position = rows ? ListedRows.positionOf(rows, rowId) : -1;
  return position >= mountedRows.from && position < mountedRows.to;
}

/** Returns `true` when `path` is shown and every ancestor master row up to the root is mounted. Runs in `O(depth)` lookups. */
export function isLevelMounted(state: DraftGridState, path: LevelPath): boolean {
  return OpenLevels.isShown(state.openLevels, path, {
    areDetailsShownUnder: (rowId) => areDetailsShownUnder(state, rowId) && isRowMounted(state, rowId),
  });
}
