// Cursor: where the user is in the grid, and the column the cursor last stood
// on in each level.
//
// The cursor is on one cell, on a whole row, or nowhere. It names its row by
// the row's id alone, which already says the level and the rows above it
// (`RowId.levelPath`), so the cursor keeps no path of its own.
//
// This module only records where the cursor is put. It does not check that
// the row is listed, shown or able to hold the cursor: `parseInput` checks
// that before a move, and the code that removes or hides the cursor's row
// moves it in the same step. Whoever moves the cursor says how the move treats
// the DOM, as its `Placement`, and every move is reported as `placed`, also
// one to where the cursor already is: a press on the cursor's own cell still
// takes focus.
//
// The remembered column is kept by level name, so sibling levels of one kind
// share it, and an entry is never removed. A level that has no such column
// ignores its entry.
//
// Landing: where the cursor goes when a change removes its row, or a row
// above it, from a list. The change asks before it is made, of the list's rows
// as they were, so nothing has to find afterwards what the cursor was on. The
// cursor stays in the list: the next row after the one that left that is
// still listed and can hold the cursor, else the nearest one before. With none,
// it goes up to the list's master row. There is no order of rows across lists:
// a list's rows are kept apart from every other's. `landingAmong` reads the
// rows by position, so it touches only the rows it passes over.
//
// In this file: Types, then the functions others call (Constructors, Reads,
// Updates), then Internal, which only this file uses.

import { LevelPath, PMap, RowId, type ColId } from "../shared";

// ============================================================================
// Types
// ============================================================================

/** Where the cursor is, and the columns it remembers. By convention, only the functions here read its fields or make a new one. */
export type Cursor = {
  readonly position: CursorPosition;
  /** The column the cursor last stood on, by level name. */
  readonly rememberedColumn: PMap<string, ColId>;
};

/** Where the cursor is: nowhere, on a whole row, or on one cell of a row. */
export type CursorPosition =
  | { readonly at: "none" }
  | { readonly at: "row"; readonly rowId: RowId }
  | { readonly at: "cell"; readonly rowId: RowId; readonly colId: ColId };

/**
 * How a move treats the DOM: whether the cursor's cell takes keyboard focus or
 * focus stays where it is, and whether the cursor's cell or row is scrolled
 * into view or the scroll position is kept.
 */
export type Placement = { readonly focus: "take" | "keep"; readonly scroll: "reveal" | "keep" };

/** The cursor was put at `to`, from `from`; also when the two are the same place. */
export type CursorChange = {
  readonly kind: "placed";
  readonly from: CursorPosition;
  readonly to: CursorPosition;
  readonly placement: Placement;
};

/**
 * The rows of one list as they were before a change, as `landingAmong` asks
 * of them. Each is read by its position, only when the landing passes over it.
 */
export type LandingRows = {
  /** How many rows the list had. */
  readonly count: number;
  /** Where the row that leaves stood among them: the cursor's own row, or the row of this list above it. */
  readonly origin: number;
  /** The row at `position`, if the change leaves it listed and able to hold the cursor; otherwise undefined. */
  landingAt(position: number): RowId | undefined;
};

/** Where the cursor lands in a list: on one of its rows, or on the list's master row, which the root has none of. */
export type Landing = { readonly to: "row"; readonly rowId: RowId } | { readonly to: "master" };

/** The next value, the same object when nothing it holds changed, and what changed. */
export type CursorTransition = readonly [Cursor, readonly CursorChange[]];

// ============================================================================
// Constructors
// ============================================================================

/** No cursor, and no column remembered. */
export function create(): Cursor {
  return { position: NO_POSITION, rememberedColumn: PMap.empty() };
}

// ============================================================================
// Reads
// ============================================================================

/** Where the cursor is: the same object for as long as it stays there. */
export function positionOf(cursor: Cursor): CursorPosition {
  return cursor.position;
}

/**
 * Where the cursor lands when the row at `rows.origin` leaves its list: the
 * next row after it that `rows.landingAt` gives, else the nearest before it,
 * else the list's master row. Costs a read of each row it passes over: the
 * rows that left next to the origin, and all of them only when no row of the
 * list is left that can hold the cursor.
 */
export function landingAmong(rows: LandingRows): Landing {
  for (let position = rows.origin + 1; position < rows.count; position++) {
    const rowId = rows.landingAt(position);
    if (rowId !== undefined) return { to: "row", rowId };
  }
  for (let position = Math.min(rows.origin, rows.count) - 1; position >= 0; position--) {
    const rowId = rows.landingAt(position);
    if (rowId !== undefined) return { to: "row", rowId };
  }
  return TO_MASTER;
}

/**
 * The column the cursor takes when it lands in a level named `levelName`,
 * whose columns are `columns`: the one it remembers for that level while the
 * level has it, else the column it is on if the level has that one, else the
 * level's first. None for a level with no columns.
 */
export function landingColumn(cursor: Cursor, levelName: string, columns: readonly { readonly id: ColId }[]): ColId | undefined {
  const hasColumn = (colId: ColId) => columns.some((column) => column.id === colId);
  const remembered = cursor.rememberedColumn.get(levelName);
  if (remembered !== undefined && hasColumn(remembered)) return remembered;
  const { position } = cursor;
  if (position.at === "cell" && hasColumn(position.colId)) return position.colId;
  return columns[0]?.id;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * The cursor put at `to`, which the caller has checked, and its `placed`
 * change. A move to a cell remembers its column for the cell's level. Costs a
 * path copy of the remembered columns, and nothing that grows with the rows.
 */
export function moveTo(cursor: Cursor, to: CursorPosition, placement: Placement): CursorTransition {
  const from = cursor.position;
  const position = positionEquals(from, to) ? from : to;
  const rememberedColumn =
    to.at === "cell" ? cursor.rememberedColumn.set(LevelPath.levelName(RowId.levelPath(to.rowId)), to.colId) : cursor.rememberedColumn;
  const next = position === from && rememberedColumn === cursor.rememberedColumn ? cursor : { position, rememberedColumn };
  return [next, [{ kind: "placed", from, to: position, placement }]];
}

// ============================================================================
// Internal
// ============================================================================

const NO_POSITION: CursorPosition = { at: "none" };
const TO_MASTER: Landing = { to: "master" };

function positionEquals(a: CursorPosition, b: CursorPosition): boolean {
  switch (a.at) {
    case "none":
      return b.at === "none";
    case "row":
      return b.at === "row" && a.rowId === b.rowId;
    case "cell":
      return b.at === "cell" && a.rowId === b.rowId && a.colId === b.colId;
  }
}
