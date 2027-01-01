// Pure cursor navigation helpers for keyboard movement and cross-row
// relocation, used by `transition/commands.ts` and `transition/grid-draft.ts`.
// This module holds no state and mutates nothing.
//
// Vertical navigation follows the top-to-bottom mounted row order: each listed
// row is followed by its expanded detail levels (in schema order), and then by
// the next row in its own level. Instead of flattening every row in the grid,
// these functions step directly from the cursor's current row (entering detail
// levels, advancing within a level, or stepping back to a parent row), so cost
// depends only on the rows skipped and levels entered rather than total grid
// size.
//
// Three invariants keep this traversal simple:
// - The cursor is always on a listed row of a shown level, so any detail level
//   under an expanded row in that level is shown without re-checking
//   `isLevelShown`.
// - Every row kind that can have detail levels can also hold the cursor, so
//   skipping an unfocusable row never skips detail levels.
// - A detail level with no focusable rows (empty, loading, or failed initial
//   fetch) is skipped as a whole.

import { Cursor, type CursorLocation } from "../cursor";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, LevelPath, RowId, type ColId, type NavigationDirection, type PageAnswer } from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** Result of computing a cursor move. */
export type CursorMove =
  /** Move the cursor to `location` (guaranteed to differ from the current location). */
  | { readonly kind: "to"; readonly location: CursorLocation }
  /** Leave the cursor where it is, and send keyboard focus to `button` of the pager of the root level, whose path is `path`. */
  | { readonly kind: "toPager"; readonly path: LevelPath; readonly button: "next" | "previous" }
  /** Do not move the cursor. */
  | { readonly kind: "stay" };

/** A direction in which the end of a run of selected rows can go. */
export type RunDirection = Extract<NavigationDirection, "down" | "up" | "pageDown" | "pageUp" | "start" | "end">;

// ============================================================================
// Reads
// ============================================================================

/**
 * Computes the next cursor location from the current cursor in `direction`, or
 * returns `{ kind: "stay" }` if the cursor cannot move or would land on its
 * current location.
 *
 * - If the cursor is `{ at: "none" }`, every direction moves to the first cell
 *   of the first focusable row in the grid, or to the whole row in a grid whose
 *   cursor stops on rows.
 * - `"down"` and `"up"` move one focusable row vertically and choose the column
 *   via `cursorLocationOnRow`. Past the last row of the grid, `"down"` leads to
 *   the pager when the root level has a next page, and otherwise wraps to the
 *   first row. `"up"` past the first row does the same with an earlier page. The
 *   page is that of the rows on screen (`ListedRows.page`), and the pages of a
 *   detail level do not count. No other direction leads to the pager.
 * - `"pageDown"` and `"pageUp"` step by `pageRowCount` focusable rows and clamp
 *   at the last or first focusable row.
 * - `"start"` and `"end"` jump to the first or last focusable row in the grid.
 * - `"left"` and `"right"` move one column across the current row (wrapping at
 *   row edges), and `"rowStart"` and `"rowEnd"` jump to the first or last column
 *   of the current row. All four return `{ kind: "stay" }` when the cursor is on
 *   a whole row (`at: "row"`).
 * - `"next"` and `"previous"` advance across cells and rows, or from row to row
 *   when the cursor is on a whole row, wrapping at the grid's edges.
 */
export function wrappedCursorMove(
  state: DraftGridState,
  direction: NavigationDirection,
  pageRowCount: number,
): CursorMove {
  const from = Cursor.locationOf(state.cursor);
  if (from.at === "none") return cursorMoveTo(state, firstLocation(state));
  switch (direction) {
    case "down": {
      const rowId = rowIdBelow(state, from.rowId, from.at);
      const page = rootPageOf(state);
      if (rowId === undefined && page !== null && !page.isLast) return moveToPager(state, "next");
      return cursorMoveTo(state, cursorLocationOnRow(state, rowId ?? firstRowId(state, from.at)));
    }
    case "up": {
      const rowId = rowIdAbove(state, from.rowId, from.at);
      const page = rootPageOf(state);
      if (rowId === undefined && page !== null && page.number > 1) return moveToPager(state, "previous");
      return cursorMoveTo(state, cursorLocationOnRow(state, rowId ?? lastRowId(state, from.at)));
    }
    case "pageDown":
      return cursorMoveTo(state, cursorLocationOnRow(state, rowIdAfterPage(state, from, "down", pageRowCount)));
    case "pageUp":
      return cursorMoveTo(state, cursorLocationOnRow(state, rowIdAfterPage(state, from, "up", pageRowCount)));
    case "start":
      return cursorMoveTo(state, cursorLocationOnRow(state, firstRowId(state, from.at)));
    case "end":
      return cursorMoveTo(state, cursorLocationOnRow(state, lastRowId(state, from.at)));
    case "left":
    case "right":
    case "rowStart":
    case "rowEnd":
      return from.at === "row" ? STAY : moveAlongRow(state, from, direction);
    case "next":
    case "previous":
      return from.at === "row"
        ? moveToWholeRowBeside(state, from.rowId, direction)
        : moveAlongRow(state, from, direction);
  }
}

/**
 * Builds the `CursorLocation` for placing the cursor on `rowId` (whether in
 * the current level or a different one). If the cursor is currently on a whole
 * row (`at: "row"`), or the grid's cursor stops on rows, this returns
 * `{ at: "row", rowId }`. Otherwise, it picks
 * the column via `Cursor.colIdForLevel`. Returns `{ at: "none" }` if `rowId` is
 * undefined or the row's level has no columns.
 */
export function cursorLocationOnRow(state: DraftGridState, rowId: RowId | undefined): CursorLocation {
  if (rowId === undefined) return NO_LOCATION;
  const isOnWholeRow =
    Cursor.locationOf(state.cursor).at === "row" || OpenLevels.cursorStopsOn(state.openLevels) === "row";
  if (isOnWholeRow) return { at: "row", rowId };
  const path = RowId.levelPath(rowId);
  return cellLocation(
    rowId,
    Cursor.colIdForLevel(state.cursor, LevelPath.levelName(path), OpenLevels.columnsOf(state.openLevels, path)),
  );
}

/**
 * Returns the row that the end of a run of selected rows goes to from `rowId` in
 * `direction`. Unlike a move of the cursor it stays in its level, whose listed rows are
 * `rows`, and stops at the edges. It passes over a row that cannot hold a cursor on the
 * whole row, such as a subtotal.
 */
export function rowIdOfRunEnd(
  rows: ListedRows,
  rowId: RowId,
  direction: RunDirection,
  pageRowCount: number,
): RowId | undefined {
  const position = ListedRows.positionOf(rows, rowId);
  const last = ListedRows.count(rows) - 1;
  const towardsEnd = (to: number) =>
    ListedRows.nearestCursorRowId(rows, to, "down", "row") ?? ListedRows.nearestCursorRowId(rows, to, "up", "row");
  const towardsStart = (to: number) =>
    ListedRows.nearestCursorRowId(rows, to, "up", "row") ?? ListedRows.nearestCursorRowId(rows, to, "down", "row");
  switch (direction) {
    case "down":
      return towardsEnd(Math.min(position + 1, last));
    case "pageDown":
      return towardsEnd(Math.min(position + pageRowCount, last));
    case "end":
      return towardsEnd(last);
    case "up":
      return towardsStart(Math.max(position - 1, 0));
    case "pageUp":
      return towardsStart(Math.max(position - pageRowCount, 0));
    case "start":
      return towardsStart(0);
  }
}

// ============================================================================
// Internal
// ============================================================================

type RowDirection = Extract<NavigationDirection, "down" | "up">;
type ColumnDirection = Extract<NavigationDirection, "left" | "right" | "rowStart" | "rowEnd" | "next" | "previous">;
type CursorAt = "row" | "cell";

const STAY = { kind: "stay" } as const;
const NO_LOCATION: CursorLocation = { at: "none" };

/** Wraps `location` in a `CursorMove`, returning `STAY` if `location` is `"none"` or matches the current cursor. */
function cursorMoveTo(state: DraftGridState, location: CursorLocation): CursorMove {
  const isMove = location.at !== "none" && !Cursor.locationEquals(location, Cursor.locationOf(state.cursor));
  return isMove ? { kind: "to", location } : STAY;
}

/** Moves a cursor on a whole row to the next or previous focusable row, wrapping around the ends of the grid. */
function moveToWholeRowBeside(state: DraftGridState, rowId: RowId, direction: "next" | "previous"): CursorMove {
  const beside =
    direction === "next"
      ? (rowIdBelow(state, rowId, "row") ?? firstRowId(state, "row"))
      : (rowIdAbove(state, rowId, "row") ?? lastRowId(state, "row"));
  return cursorMoveTo(state, cursorLocationOnRow(state, beside));
}

function moveToPager(state: DraftGridState, button: "next" | "previous"): CursorMove {
  return { kind: "toPager", path: OpenLevels.rootPath(state.openLevels), button };
}

/** Returns the page that the root level's rows are, or null when they are the whole list or have not loaded. */
function rootPageOf(state: DraftGridState): PageAnswer | null {
  const rows = state.rowsByLevel.get(OpenLevels.rootPath(state.openLevels));
  return rows ? ListedRows.page(rows) : null;
}

/**
 * Computes a horizontal cell move from `from` across the columns of its level:
 * - `"rowStart"` / `"rowEnd"`: jumps to the first or last column of the same row.
 * - `"right"` / `"left"`: moves one column right or left, wrapping to the
 *   opposite end of the same row at the edge.
 * - `"next"` / `"previous"`: moves one column right or left, advancing to the first
 *   cell of the next row or the last cell of the previous row at the edge
 *   (wrapping around to the other end of the grid at its last or first row).
 */
function moveAlongRow(
  state: DraftGridState,
  from: Extract<CursorLocation, { at: "cell" }>,
  direction: ColumnDirection,
): CursorMove {
  const { rowId } = from;
  const columns = OpenLevels.columnsOf(state.openLevels, RowId.levelPath(rowId));
  const columnIndex = columns.findIndex((column) => column.id === from.colId);
  const nextColId = columns[columnIndex + 1]?.id;
  const previousColId = columns[columnIndex - 1]?.id;
  switch (direction) {
    case "rowStart":
      return cursorMoveTo(state, locationAtRowEdge(state, rowId, "first"));
    case "rowEnd":
      return cursorMoveTo(state, locationAtRowEdge(state, rowId, "last"));
    case "right":
      return cursorMoveTo(
        state,
        nextColId === undefined ? locationAtRowEdge(state, rowId, "first") : cellLocation(rowId, nextColId),
      );
    case "left":
      return cursorMoveTo(
        state,
        previousColId === undefined ? locationAtRowEdge(state, rowId, "last") : cellLocation(rowId, previousColId),
      );
    case "next": {
      if (nextColId !== undefined) return cursorMoveTo(state, cellLocation(rowId, nextColId));
      const nextRowId = rowIdBelow(state, rowId, "cell") ?? firstRowId(state, "cell");
      return cursorMoveTo(state, locationAtRowEdge(state, nextRowId, "first"));
    }
    case "previous": {
      if (previousColId !== undefined) return cursorMoveTo(state, cellLocation(rowId, previousColId));
      const previousRowId = rowIdAbove(state, rowId, "cell") ?? lastRowId(state, "cell");
      return cursorMoveTo(state, locationAtRowEdge(state, previousRowId, "last"));
    }
  }
}

/** Returns the first focusable row of the grid, or its first cell in a grid whose cursor stops on cells. */
function firstLocation(state: DraftGridState): CursorLocation {
  const isOnWholeRow = OpenLevels.cursorStopsOn(state.openLevels) === "row";
  const rowId = firstRowId(state, isOnWholeRow ? "row" : "cell");
  return isOnWholeRow ? cursorLocationOnRow(state, rowId) : locationAtRowEdge(state, rowId, "first");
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
    const beside = direction === "down" ? rowIdBelow(state, rowId, from.at) : rowIdAbove(state, rowId, from.at);
    if (beside === undefined) return rowId;
    rowId = beside;
  }
  return rowId;
}

/**
 * Finds the next focusable row below `rowId` in top-to-bottom order, or undefined at the end of the grid:
 * 1. First focusable row inside `rowId`'s expanded detail levels.
 * 2. Otherwise, the next focusable row in `rowId`'s own level.
 * 3. Otherwise, walks up to ancestor rows, checking remaining sibling detail
 *    levels after the level we exited and then the next row in the ancestor's level.
 */
function rowIdBelow(state: DraftGridState, rowId: RowId, at: CursorAt): RowId | undefined {
  const inside = edgeRowIdAmong(state, shownDetailsOf(state, rowId), "down", at);
  if (inside !== undefined) return inside;
  for (let from = rowId; ;) {
    const next = nextRowIdInLevel(state, from, "down", at);
    if (next !== undefined) return next;
    const path = RowId.levelPath(from);
    const masterRowId = RowId.masterOf(path);
    if (masterRowId === null) return undefined;
    const details = shownDetailsOf(state, masterRowId);
    const inLaterLevel = edgeRowIdAmong(state, details.slice(details.indexOf(path) + 1), "down", at);
    if (inLaterLevel !== undefined) return inLaterLevel;
    from = masterRowId;
  }
}

/**
 * Finds the previous focusable row above `rowId` in top-to-bottom order (the inverse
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
  const lastRowIdUnder = (masterRowId: RowId) => edgeRowIdAmong(state, shownDetailsOf(state, masterRowId), "up", at);
  let last = rowId;
  for (let under = lastRowIdUnder(last); under !== undefined; under = lastRowIdUnder(last)) last = under;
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
