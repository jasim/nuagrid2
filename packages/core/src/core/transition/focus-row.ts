// Carries out a `focusRow`: the cursor goes to a row that need not be loaded, listed
// or in an open level yet.
//
// There are two parts. `expandDownToRow` gets the row listed, and knows nothing of the
// cursor. This module keeps the move waiting while that takes a fetch, and puts the
// cursor on the row once it is listed.
//
// `continueFocusRow` runs at the end of every transition, and does nothing unless a
// move waits (`Cursor.waitingMoveOf`). The answer to a fetch is a transition too, so
// the move goes on when the rows that it waits for arrive. The transitions before that,
// such as each step of a scroll, do not walk down to the row again: to find the rows
// above a row takes longer the more rows stand between them.

import { Cursor, type CursorLocation, type WaitingMove } from "../cursor";
import { DataSync } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { cursorLocationOnRow, isLevelShown } from "../movement";
import { canHoldCursor, type LevelPath, type LevelRow } from "../shared";
import { expandDownToRow } from "./expand-down-to-row";
import type { GridDraft } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

// ============================================================================
// Updates
// ============================================================================

/** Takes the `focusRow` that waits as far as the loaded rows allow: to its row, to the next level without rows, or to its end. Does nothing if none waits. */
export function continueFocusRow(draft: GridDraft): void {
  const move = Cursor.waitingMoveOf(draft.current().cursor);
  if (move === null) return;
  // The user collapsed a row above it, or an answer left that row out.
  if (!isLevelShown(draft.current(), move.path)) return draft.endFocusRow("cancelled");
  if (isFetchingFirstRows(draft.current(), move.path)) return;

  const way = expandDownToRow(draft, move.rowId);
  switch (way.kind) {
    case "listed":
      return endOnRow(draft, move, way.row);
    case "waiting":
      return draft.setWaitingMovePath(way.path);
    case "notThere":
    case "cannotFind":
    case "failed":
      return draft.endFocusRow(way.kind);
  }
}

// ============================================================================
// Internal
// ============================================================================

/** Returns `true` while the level at `path` has no rows yet and a fetch for them is out. A level with rows can be fetching too, and is not waited for. */
function isFetchingFirstRows({ rowsByLevel, sync }: DraftGridState, path: LevelPath): boolean {
  const rows = rowsByLevel.get(path);
  const isLoaded = rows !== undefined && ListedRows.isLoaded(rows);
  return !isLoaded && DataSync.fetchOut(sync, path) !== undefined;
}

/** Ends `move` with the cursor on `row`, which is listed, or as `"failed"` when a row of its kind cannot hold the cursor. */
function endOnRow(draft: GridDraft, { rowId, colId, placement }: WaitingMove, row: LevelRow): void {
  const location: CursorLocation =
    colId === null ? cursorLocationOnRow(draft.current(), rowId) : { at: "cell", rowId, colId };
  if (location.at === "none" || !canHoldCursor(row.kind, location.at)) return draft.endFocusRow("failed");
  draft.endFocusRow("found");
  draft.moveCursor(location, placement);
}
