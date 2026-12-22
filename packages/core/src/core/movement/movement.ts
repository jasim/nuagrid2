// Movement: where a move of the cursor leads.
//
// It owns no state and changes none: each function answers a question about a
// state, and whoever moves the cursor asks it (`transition/commands.ts` for a
// key, `transition/grid-draft.ts` for the column on another row).
//
// It owns the order of rows across levels, which is the order the renderer
// mounts them in: a row, then its detail levels in schema order while it is
// expanded, then the next row of its own level. That order is never written out.
// A move works it out from the cursor's row, one level at a time: into the
// levels under a row, along the rows of a level, or out to the level's master
// row. So it reads the rows it passes over and a row or two for each level it
// enters or leaves, however many rows are listed and levels are open.
//
// Two facts keep that short. The cursor is always in a shown level, so a level
// under an expanded row of that level is shown too, and nothing here asks
// `OpenLevels.isShown`. And a row that can have details can hold the cursor
// (`capabilities.test.ts`), so a row that is passed over has no level to go
// into. A level with no row that can hold the cursor is passed over whole: one
// that is loading its first rows, has failed with none, or is empty.
//
// In this file: Types, then the functions others call (Reads), then Internal,
// which only this file uses.

import { Cursor, type CursorLocation } from "../cursor";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, LevelPath, RowId, type ColId, type NavigationDirection } from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** Where a move of the cursor leads. */
export type CursorMove =
  /** To another location than the cursor's. */
  | { readonly kind: "to"; readonly location: CursorLocation }
  /** Past the last row of the grid, for "down" and "next", or past its first, for "up" and "prev". */
  | { readonly kind: "pastEdge"; readonly direction: EdgeDirection }
  /** Nowhere: the cursor stays where it is. */
  | { readonly kind: "stay" };

// ============================================================================
// Reads
// ============================================================================

/**
 * Where the cursor goes from where it is, in `direction`. With no cursor,
 * every direction leads to the first cell of the grid that can hold it. A page
 * is `rowsPerPage` rows down or up, and ends at the grid's last or first row.
 * A cursor on a whole row has no columns to move along, so it stays.
 */
export function cursorMoveInDirection(
  state: DraftGridState,
  direction: NavigationDirection,
  rowsPerPage: number,
): CursorMove {
  const from = Cursor.locationOf(state.cursor);
  if (from.at === "none") return moveTo(state, locationAtRowEdge(state, firstRowId(state, "cell"), "first"));
  switch (direction) {
    case "down":
    case "up": {
      const rowId = rowIdBeside(state, from.rowId, direction, from.at);
      return rowId === undefined ? { kind: "pastEdge", direction } : moveTo(state, cursorLocationOnRow(state, rowId));
    }
    case "pageDown":
      return moveTo(state, cursorLocationOnRow(state, rowIdAfterPage(state, from, "down", rowsPerPage)));
    case "pageUp":
      return moveTo(state, cursorLocationOnRow(state, rowIdAfterPage(state, from, "up", rowsPerPage)));
    case "start":
      return moveTo(state, cursorLocationOnRow(state, firstRowId(state, from.at)));
    case "end":
      return moveTo(state, cursorLocationOnRow(state, lastRowId(state, from.at)));
    case "left":
    case "right":
    case "rowStart":
    case "rowEnd":
    case "next":
    case "prev":
      return from.at === "row" ? STAY : moveAlongRow(state, from, direction);
  }
}

/**
 * Where a move that went past the grid's last or first row ends: on the other
 * edge row, "next" on its first cell, "prev" on its last, and "down" and "up" in
 * the column `cursorLocationOnRow` says.
 */
export function cursorMovePastEdge(
  state: DraftGridState,
  direction: EdgeDirection,
): Exclude<CursorMove, { kind: "pastEdge" }> {
  const from = Cursor.locationOf(state.cursor);
  if (from.at === "none") return STAY;
  switch (direction) {
    case "down":
      return moveTo(state, cursorLocationOnRow(state, firstRowId(state, from.at)));
    case "up":
      return moveTo(state, cursorLocationOnRow(state, lastRowId(state, from.at)));
    case "next":
      return moveTo(state, locationAtRowEdge(state, firstRowId(state, from.at), "first"));
    case "prev":
      return moveTo(state, locationAtRowEdge(state, lastRowId(state, from.at), "last"));
  }
}

/**
 * The cursor's location on the row `rowId`, of its own level or another: the
 * whole row for a cursor on a whole row, else the cell in the column
 * `Cursor.colIdForLevel` says. None for a level with no columns, or no row.
 */
export function cursorLocationOnRow(state: DraftGridState, rowId: RowId | undefined): CursorLocation {
  if (rowId === undefined) return NOWHERE;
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

/** The directions that can lead past the grid's last or first row. */
type EdgeDirection = Extract<NavigationDirection, "down" | "up" | "next" | "prev">;
type RowDirection = Extract<NavigationDirection, "down" | "up">;
type ColumnDirection = Extract<NavigationDirection, "left" | "right" | "rowStart" | "rowEnd" | "next" | "prev">;
type CursorAt = "row" | "cell";

const STAY = { kind: "stay" } as const;
const NOWHERE: CursorLocation = { at: "none" };

/** The move to `location`: none when the cursor is there already, or there is no such place. */
function moveTo(state: DraftGridState, location: CursorLocation): Exclude<CursorMove, { kind: "pastEdge" }> {
  const isMove = location.at !== "none" && !Cursor.locationEquals(location, Cursor.locationOf(state.cursor));
  return isMove ? { kind: "to", location } : STAY;
}

/** A move from the cell `from` along the columns of its level, and for "next" and "prev" on to the row beside it. */
function moveAlongRow(
  state: DraftGridState,
  from: Extract<CursorLocation, { at: "cell" }>,
  direction: ColumnDirection,
): CursorMove {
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
    case "prev": {
      if (before !== undefined) return moveTo(state, cellLocation(rowId, before));
      const rowAbove = rowIdBeside(state, rowId, "up", "cell");
      return rowAbove === undefined
        ? { kind: "pastEdge", direction }
        : moveTo(state, locationAtRowEdge(state, rowAbove, "last"));
    }
  }
}

function cellLocation(rowId: RowId, colId: ColId | undefined): CursorLocation {
  return colId === undefined ? NOWHERE : { at: "cell", rowId, colId };
}

/** The first or last cell of the row `rowId`. */
function locationAtRowEdge(state: DraftGridState, rowId: RowId | undefined, edge: "first" | "last"): CursorLocation {
  if (rowId === undefined) return NOWHERE;
  const columns = OpenLevels.columnsOf(state.openLevels, RowId.levelPath(rowId));
  return cellLocation(rowId, columns.at(edge === "first" ? 0 : -1)?.id);
}

/** The grid's first row that can hold the cursor. It is a row of the root: a row above it that cannot hold the cursor has no details. */
function firstRowId(state: DraftGridState, at: CursorAt): RowId | undefined {
  return edgeRowIdAmong(state, [OpenLevels.rootPath(state.openLevels)], "down", at);
}

/** The grid's last row that can hold the cursor: the root's last, or the last under it. */
function lastRowId(state: DraftGridState, at: CursorAt): RowId | undefined {
  const rowId = edgeRowIdAmong(state, [OpenLevels.rootPath(state.openLevels)], "up", at);
  return rowId && lastRowIdAtOrUnder(state, rowId, at);
}

/** The row `rowsPerPage` rows down or up from the cursor's, or the last there is on the way. */
function rowIdAfterPage(
  state: DraftGridState,
  from: Exclude<CursorLocation, { at: "none" }>,
  direction: RowDirection,
  rowsPerPage: number,
): RowId {
  let { rowId } = from;
  for (let passed = 0; passed < rowsPerPage; passed++) {
    const beside = rowIdBeside(state, rowId, direction, from.at);
    if (beside === undefined) return rowId;
    rowId = beside;
  }
  return rowId;
}

/** The row next to `rowId` that can hold the cursor, in the order of rows across levels; undefined past the grid's last or first row. */
function rowIdBeside(state: DraftGridState, rowId: RowId, direction: RowDirection, at: CursorAt): RowId | undefined {
  return direction === "down" ? rowIdBelow(state, rowId, at) : rowIdAbove(state, rowId, at);
}

/** Into the levels under the row; else along its own level; else out, on from the master row past the level it came from. */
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

/** The mirror of `rowIdBelow`: the last row at or under the row above in its level; else under the levels before its own; else the master row. */
function rowIdAbove(state: DraftGridState, rowId: RowId, at: CursorAt): RowId | undefined {
  const path = RowId.levelPath(rowId);
  const master = RowId.masterOf(path);
  let above = nextRowIdInLevel(state, rowId, "up", at);
  if (above === undefined && master !== null) {
    const details = shownDetailsOf(state, master);
    above = edgeRowIdAmong(state, details.slice(0, details.indexOf(path)), "up", at);
    if (above === undefined) return master;
  }
  return above && lastRowIdAtOrUnder(state, above, at);
}

/** The last row under `rowId`, however deep, or `rowId` itself when it has none under it. */
function lastRowIdAtOrUnder(state: DraftGridState, rowId: RowId, at: CursorAt): RowId {
  const lastRowUnder = (master: RowId) => edgeRowIdAmong(state, shownDetailsOf(state, master), "up", at);
  let last = rowId;
  for (let under = lastRowUnder(last); under !== undefined; under = lastRowUnder(last)) last = under;
  return last;
}

/** The nearest row down or up from `rowId` in its own level that can hold the cursor. */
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

/** Of the levels at `paths`, in order: the first row that can hold the cursor, going "down" from their start, or the last, going "up" from their end. */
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

/** The levels shown under a row of a shown level, in schema order: none while the row is collapsed. */
function shownDetailsOf(state: DraftGridState, rowId: RowId): readonly LevelPath[] {
  return Expansion.isExpanded(state.detailsExpansion, rowId) ? OpenLevels.detailsOf(state.openLevels, rowId) : [];
}
