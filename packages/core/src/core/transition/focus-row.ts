// Carries out a `focusRow`: the cursor goes to a row that need not be loaded, listed
// or in an open level yet.
//
// `continueFocusRow` runs at the end of every transition, and does nothing unless a
// move waits (`Cursor.waitingMoveOf`). It walks from the root level down to the row,
// once for each level on the way, and expands what hides the next row. At the first
// level without rows it stops and waits. The answer to that fetch is a transition
// too, so the walk then starts again from the root: nothing is stored of how far it
// came but the level that it waits for.
//
//   focusRow(line "a" of order "7")
//     orders   loaded, has 7     -> expand 7 and what hides it
//     lines    no rows yet       -> wait for them
//   the lines arrive
//     orders   loaded, has 7     -> nothing left to expand
//     lines    loaded, has "a"   -> the cursor goes there: "found"
//
// The grid looks only among rows that it has. Where it cannot know whether the row
// exists, as under a pager, it says so and searches nothing.

import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { cursorLocationOnRow, isLevelShown } from "../movement";
import { OpenLevels } from "../open-levels";
import { canHoldCursor, Expansion, RowId, type LevelPath } from "../shared";
import type { GridDraft } from "./grid-draft";

// ============================================================================
// Updates
// ============================================================================

/** Takes the `focusRow` that waits as far as the loaded rows allow: to its row, to the next level without rows, or to its end. Does nothing if none waits. */
export function continueFocusRow(draft: GridDraft): void {
  const move = Cursor.waitingMoveOf(draft.current().cursor);
  if (move === null) return;
  // The user collapsed a row above it, or an answer left that row out.
  if (!isLevelShown(draft.current(), move.path)) return draft.endFocusRow("cancelled");

  for (const rowId of rowIdsDownTo(move.rowId)) {
    const path = RowId.levelPath(rowId);
    const { rowsByLevel, sync, openLevels } = draft.current();
    const rows = rowsByLevel.get(path);
    if (rows === undefined || !ListedRows.isLoaded(rows)) {
      if (DataSync.loadAt(sync, path)?.status === "error") return draft.endFocusRow("failed");
      return draft.waitForFirstRows(path);
    }

    const row = ListedRows.byId(rows, rowId);
    if (row === undefined) return draft.endFocusRow(ListedRows.page(rows) === null ? "notThere" : "cannotFind");
    expandRowsAbove(draft, path, ListedRows.rowIdsAbove(rows, rowId));

    if (rowId === move.rowId) {
      const location = cursorLocationOnRow(draft.current(), rowId);
      if (location.at === "none" || !canHoldCursor(row.kind, location.at)) return draft.endFocusRow("failed");
      draft.endFocusRow("found");
      return draft.moveCursor(location, move.placement);
    }
    if (!OpenLevels.canExpandDetails(openLevels, path, row)) return draft.endFocusRow("notThere");
    expandDetails(draft, path, rowId);
  }
}

// ============================================================================
// Internal
// ============================================================================

/** Returns the master rows above `rowId` from the root level down, and then `rowId`. */
function rowIdsDownTo(rowId: RowId): readonly RowId[] {
  const masterRowId = RowId.masterOf(RowId.levelPath(rowId));
  return masterRowId === null ? [rowId] : [...rowIdsDownTo(masterRowId), rowId];
}

/** Expands those of `rowIds`, rows of `path`, that are collapsed. */
function expandRowsAbove(draft: GridDraft, path: LevelPath, rowIds: readonly RowId[]): void {
  const { rowExpansion } = draft.current();
  const collapsed = rowIds.filter((rowId) => !Expansion.isExpanded(rowExpansion, rowId));
  if (collapsed.length > 0) draft.setRowExpansion(Expansion.expandRows(rowExpansion, collapsed), path, collapsed);
}

function expandDetails(draft: GridDraft, path: LevelPath, rowId: RowId): void {
  const { detailsExpansion } = draft.current();
  if (Expansion.isExpanded(detailsExpansion, rowId)) return;
  draft.setDetailsExpansion(Expansion.setRowExpanded(detailsExpansion, rowId, true), path, [rowId]);
}
