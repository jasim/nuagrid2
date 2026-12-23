// Pure functions that compute the next cursor location for keyboard navigation
// and cross-row relocation (`transition/commands.ts` and `transition/grid-draft.ts`).
// This module holds no state and mutates nothing.
//
// Vertical navigation follows the same top-to-bottom row order that the renderer
// displays: each row is followed by its detail levels (in schema order) while
// that row is expanded, and then by the next row in its own level. Rather than
// flattening all rows into an array, these functions step directly from the
// cursor's current row—entering detail levels, advancing within a level, or
// stepping back up to a parent row. As a result, a move only reads the rows it
// skips over and at most a row or two per level it enters or exits, regardless
// of total grid size.
//
// Two invariants simplify this traversal:
// - The cursor is always in a visible level, so any detail level under an
//   expanded row in that level is also visible. These functions therefore do
//   not need to call `OpenLevels.isShown`.
// - Every row kind that can have detail levels can also hold the cursor (tested
//   in `capabilities.test.ts`), so any unfocusable row that is skipped over
//   cannot have detail levels to enter.
// - A detail level that has no focusable rows (for example, while loading its
//   first rows, after an initial load failure, or when empty) is skipped as a
//   whole.
//
// File layout: Types, exported Reads, and Internal helpers.

import { Cursor, type CursorLocation } from "../cursor";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, LevelPath, RowId, type ColId, type NavigationDirection } from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** Result of computing a cursor move. */
export type CursorMove =
  /** Move the cursor to `location` (guaranteed to differ from the current location). */
  | { readonly kind: "to"; readonly location: CursorLocation }
  /** Do not move the cursor. */
  | { readonly kind: "stay" };

// ============================================================================
// Reads
// ============================================================================

/**
 * Computes where the cursor moves from its current location in `direction`,
 * around to the other end of the grid when that crosses its first or last row.
 */
export function wrappedCursorMove(
  state: DraftGridState,
  direction: NavigationDirection,
  pageRowCount: number,
): CursorMove {
  const move = cursorMoveInDirection(state, direction, pageRowCount);
  return move.kind === "pastEdge" ? cursorMovePastEdge(state, move.direction) : move;
}

/**
 * Builds the `CursorLocation` for placing the cursor on `rowId` (whether in
 * the current level or a different one). If the cursor is currently on a whole
 * row (`at: "row"`), this returns `{ at: "row", rowId }`. Otherwise, it picks
 * the column via `Cursor.colIdForLevel`. Returns `{ at: "none" }` if `rowId` is
 * undefined or the row's level has no columns.
 */
export function cursorLocationOnRow(state: DraftGridState, rowId: RowId | undefined): CursorLocation {
  if (rowId === undefined) return NO_LOCATION;
  if (Cursor.locationOf(state.cursor).at === "row") return { at: "row", rowId };
  const path = RowId.levelPath(rowId);
  return cellLocation(
    rowId,
    Cursor.colIdForLevel(state.cursor, LevelPath.levelName(path), OpenLevels.columnsOf(state.openLevels, path)),
  );
}

// ============================================================================
// Internal
// ============================================================================

/** A cursor move before it is wrapped around the grid. */
type UnwrappedCursorMove =
  | CursorMove
  /** The move crossed the last row ("down" or "next") or the first row ("up" or "previous") of the grid. */
  | { readonly kind: "pastEdge"; readonly direction: EdgeDirection };

/**
 * Computes where the cursor moves from its current location in `direction`.
 *
 * - If there is no cursor (`at: "none"`), every direction moves to the first
 *   focusable cell in the grid.
 * - `pageDown` and `pageUp` step by `pageRowCount` focusable rows and clamp at
 *   the last or first row of the grid.
 * - `down`, `up`, `next`, and `previous` return `{ kind: "pastEdge", direction }`
 *   if the move crosses the start or end of the grid.
 * - Horizontal directions (`left`, `right`, `rowStart`, `rowEnd`, `next`, `previous`)
 *   return `{ kind: "stay" }` when the cursor is on a whole row (`at: "row"`),
 *   because a whole-row cursor has no columns to step across.
 */
function cursorMoveInDirection(
  state: DraftGridState,
  direction: NavigationDirection,
  pageRowCount: number,
): UnwrappedCursorMove {
  const from = Cursor.locationOf(state.cursor);
  if (from.at === "none") return moveTo(state, locationAtRowEdge(state, firstRowId(state, "cell"), "first"));
  switch (direction) {
    case "down":
    case "up": {
      const rowId = rowIdBeside(state, from.rowId, direction, from.at);
      return rowId === undefined ? { kind: "pastEdge", direction } : moveTo(state, cursorLocationOnRow(state, rowId));
    }
    case "pageDown":
      return moveTo(state, cursorLocationOnRow(state, rowIdAfterPage(state, from, "down", pageRowCount)));
    case "pageUp":
      return moveTo(state, cursorLocationOnRow(state, rowIdAfterPage(state, from, "up", pageRowCount)));
    case "start":
      return moveTo(state, cursorLocationOnRow(state, firstRowId(state, from.at)));
    case "end":
      return moveTo(state, cursorLocationOnRow(state, lastRowId(state, from.at)));
    case "left":
    case "right":
    case "rowStart":
    case "rowEnd":
    case "next":
    case "previous":
      return from.at === "row" ? STAY : moveAlongRow(state, from, direction);
  }
}

/**
 * Computes the wrapped destination after a move returns `{ kind: "pastEdge", direction }`:
 * - `"down"` wraps to the grid's first focusable row, keeping the column chosen by `cursorLocationOnRow`.
 * - `"up"` wraps to the grid's last focusable row, keeping the column chosen by `cursorLocationOnRow`.
 * - `"next"` wraps to the first cell of the grid's first focusable row.
 * - `"previous"` wraps to the last cell of the grid's last focusable row.
 */
function cursorMovePastEdge(state: DraftGridState, direction: EdgeDirection): CursorMove {
  const from = Cursor.locationOf(state.cursor);
  if (from.at === "none") return STAY;
  switch (direction) {
    case "down":
      return moveTo(state, cursorLocationOnRow(state, firstRowId(state, from.at)));
    case "up":
      return moveTo(state, cursorLocationOnRow(state, lastRowId(state, from.at)));
    case "next":
      return moveTo(state, locationAtRowEdge(state, firstRowId(state, from.at), "first"));
    case "previous":
      return moveTo(state, locationAtRowEdge(state, lastRowId(state, from.at), "last"));
  }
}

/** Directions that can cross the grid's first or last row and wrap around. */
type EdgeDirection = Extract<NavigationDirection, "down" | "up" | "next" | "previous">;
type RowDirection = Extract<NavigationDirection, "down" | "up">;
type ColumnDirection = Extract<NavigationDirection, "left" | "right" | "rowStart" | "rowEnd" | "next" | "previous">;
type CursorAt = "row" | "cell";

const STAY = { kind: "stay" } as const;
const NO_LOCATION: CursorLocation = { at: "none" };

/** Wraps `location` in a `CursorMove`, returning `STAY` if `location` is `"none"` or matches the current cursor. */
function moveTo(state: DraftGridState, location: CursorLocation): CursorMove {
  const isMove = location.at !== "none" && !Cursor.locationEquals(location, Cursor.locationOf(state.cursor));
  return isMove ? { kind: "to", location } : STAY;
}

/**
 * Computes a horizontal cell move from `from` across the columns of its level:
 * - `"rowStart"` / `"rowEnd"`: jumps to the first or last column of the same row.
 * - `"right"` / `"left"`: moves one column right or left, wrapping to the
 *   opposite end of the same row at the edge.
 * - `"next"` / `"previous"`: moves one column right or left, advancing to the first
 *   cell of the next row or the last cell of the previous row at the edge (or
 *   returning `{ kind: "pastEdge", direction }` at the grid boundary).
 */
function moveAlongRow(
  state: DraftGridState,
  from: Extract<CursorLocation, { at: "cell" }>,
  direction: ColumnDirection,
): UnwrappedCursorMove {
  const { rowId } = from;
  const columns = OpenLevels.columnsOf(state.openLevels, RowId.levelPath(rowId));
  const columnIndex = columns.findIndex((column) => column.id === from.colId);
  const after = columns[columnIndex + 1]?.id;
  const before = columns[columnIndex - 1]?.id;
  switch (direction) {
    case "rowStart":
      return moveTo(state, locationAtRowEdge(state, rowId, "first"));
    case "rowEnd":
      return moveTo(state, locationAtRowEdge(state, rowId, "last"));
    case "right":
      return moveTo(state, after === undefined ? locationAtRowEdge(state, rowId, "first") : cellLocation(rowId, after));
    case "left":
      return moveTo(
        state,
        before === undefined ? locationAtRowEdge(state, rowId, "last") : cellLocation(rowId, before),
      );
    case "next": {
      if (after !== undefined) return moveTo(state, cellLocation(rowId, after));
      const rowBelow = rowIdBeside(state, rowId, "down", "cell");
      return rowBelow === undefined
        ? { kind: "pastEdge", direction }
        : moveTo(state, locationAtRowEdge(state, rowBelow, "first"));
    }
    case "previous": {
      if (before !== undefined) return moveTo(state, cellLocation(rowId, before));
      const rowAbove = rowIdBeside(state, rowId, "up", "cell");
      return rowAbove === undefined
        ? { kind: "pastEdge", direction }
        : moveTo(state, locationAtRowEdge(state, rowAbove, "last"));
    }
  }
}

function cellLocation(rowId: RowId, colId: ColId | undefined): CursorLocation {
  return colId === undefined ? NO_LOCATION : { at: "cell", rowId, colId };
}

/** Returns the first or last cell of `rowId`, or `{ at: "none" }` if `rowId` is undefined or has no columns. */
function locationAtRowEdge(state: DraftGridState, rowId: RowId | undefined, edge: "first" | "last"): CursorLocation {
  if (rowId === undefined) return NO_LOCATION;
  const columns = OpenLevels.columnsOf(state.openLevels, RowId.levelPath(rowId));
  return cellLocation(rowId, columns.at(edge === "first" ? 0 : -1)?.id);
}

/**
 * Returns the first focusable row in the grid. This is always in the root
 * level because any unfocusable root row above it cannot have detail levels.
 */
function firstRowId(state: DraftGridState, at: CursorAt): RowId | undefined {
  return edgeRowIdAmong(state, [OpenLevels.rootPath(state.openLevels)], "down", at);
}

/** Returns the last focusable row in the grid (the root's last focusable row, or the deepest focusable row under it). */
function lastRowId(state: DraftGridState, at: CursorAt): RowId | undefined {
  const rowId = edgeRowIdAmong(state, [OpenLevels.rootPath(state.openLevels)], "up", at);
  return rowId && lastRowIdAtOrUnder(state, rowId, at);
}

/** Steps `pageRowCount` focusable rows down or up from `from`, stopping at the grid's last or first focusable row. */
function rowIdAfterPage(
  state: DraftGridState,
  from: Exclude<CursorLocation, { at: "none" }>,
  direction: RowDirection,
  pageRowCount: number,
): RowId {
  let { rowId } = from;
  for (let passed = 0; passed < pageRowCount; passed++) {
    const beside = rowIdBeside(state, rowId, direction, from.at);
    if (beside === undefined) return rowId;
    rowId = beside;
  }
  return rowId;
}

/** Returns the adjacent focusable row above or below `rowId` across all visible levels, or undefined at the grid edge. */
function rowIdBeside(state: DraftGridState, rowId: RowId, direction: RowDirection, at: CursorAt): RowId | undefined {
  return direction === "down" ? rowIdBelow(state, rowId, at) : rowIdAbove(state, rowId, at);
}

/**
 * Finds the next focusable row below `rowId` in display order:
 * 1. First focusable row inside `rowId`'s expanded detail levels.
 * 2. Otherwise, the next focusable row in `rowId`'s own level.
 * 3. Otherwise, walks up to ancestor rows, checking remaining sibling detail
 *    levels after the level we exited and then the next row in the ancestor's level.
 */
function rowIdBelow(state: DraftGridState, rowId: RowId, at: CursorAt): RowId | undefined {
  let below = edgeRowIdAmong(state, shownDetailsOf(state, rowId), "down", at);
  for (let from: RowId | null = rowId; below === undefined && from !== null;) {
    const path = RowId.levelPath(from);
    below = nextRowIdInLevel(state, from, "down", at);
    from = RowId.masterOf(path);
    if (below === undefined && from !== null) {
      const details = shownDetailsOf(state, from);
      below = edgeRowIdAmong(state, details.slice(details.indexOf(path) + 1), "down", at);
    }
  }
  return below;
}

/**
 * Finds the previous focusable row above `rowId` in display order (the inverse
 * of `rowIdBelow`):
 * 1. Deepest focusable row at or under the previous focusable row in `rowId`'s own level.
 * 2. Otherwise, deepest focusable row under earlier sibling detail levels of the same parent row.
 * 3. Otherwise, the parent (master) row itself.
 */
function rowIdAbove(state: DraftGridState, rowId: RowId, at: CursorAt): RowId | undefined {
  const path = RowId.levelPath(rowId);
  const masterRowId = RowId.masterOf(path);
  let above = nextRowIdInLevel(state, rowId, "up", at);
  if (above === undefined && masterRowId !== null) {
    const details = shownDetailsOf(state, masterRowId);
    above = edgeRowIdAmong(state, details.slice(0, details.indexOf(path)), "up", at);
    if (above === undefined) return masterRowId;
  }
  return above && lastRowIdAtOrUnder(state, above, at);
}

/** Walks down expanded detail levels from `rowId` to find its deepest last focusable descendant, or returns `rowId` if it has none. */
function lastRowIdAtOrUnder(state: DraftGridState, rowId: RowId, at: CursorAt): RowId {
  const lastRowUnder = (masterRowId: RowId) => edgeRowIdAmong(state, shownDetailsOf(state, masterRowId), "up", at);
  let last = rowId;
  for (let under = lastRowUnder(last); under !== undefined; under = lastRowUnder(last)) last = under;
  return last;
}

/** Returns the nearest focusable row below or above `rowId` within the same level, or undefined if none exists. */
function nextRowIdInLevel(
  state: DraftGridState,
  rowId: RowId,
  direction: RowDirection,
  at: CursorAt,
): RowId | undefined {
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  if (rows === undefined) return undefined;
  const position = ListedRows.positionOf(rows, rowId);
  return ListedRows.nearestCursorRowId(rows, direction === "down" ? position + 1 : position - 1, direction, at);
}

/**
 * Searches `paths` in order (or reverse order when `direction` is `"up"`) and
 * returns the first (for `"down"`) or last (for `"up"`) focusable row found.
 */
function edgeRowIdAmong(
  state: DraftGridState,
  paths: readonly LevelPath[],
  direction: RowDirection,
  at: CursorAt,
): RowId | undefined {
  for (const path of direction === "down" ? paths : [...paths].reverse()) {
    const rows = state.rowsByLevel.get(path);
    const rowId =
      rows && ListedRows.nearestCursorRowId(rows, direction === "down" ? 0 : ListedRows.count(rows) - 1, direction, at);
    if (rowId !== undefined) return rowId;
  }
  return undefined;
}

/** Returns the detail level paths under `rowId` in schema order while `rowId` is expanded, or an empty array when collapsed. */
function shownDetailsOf(state: DraftGridState, rowId: RowId): readonly LevelPath[] {
  return Expansion.isExpanded(state.detailsExpansion, rowId) ? OpenLevels.detailsOf(state.openLevels, rowId) : [];
}
