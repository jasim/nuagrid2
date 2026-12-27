// Cursor: where the user is in the grid, the edit open there, and the column
// the cursor last stood on in each level.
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
// An edit is open only on the cursor's cell, so it says nothing of where it is.
// It is kept beside the location, not in it: whoever reads the cursor is not
// handed what the user types, and a report of that changes no location. The
// cursor does not move while an edit is open: whoever moves it ends the edit
// first, and decides whether what was typed is written.
//
// The remembered column is kept by level name, so sibling levels of one kind
// share it, and an entry is never removed. A level that has no such column
// ignores its entry.
//
// When a row leaves its list (removed, filtered out, or changed to a kind that
// cannot hold the cursor), `nextRowAfterRemoval` picks where the cursor should
// move next using the list's order before the change: the next remaining row
// after it that can hold the cursor, else the nearest remaining row before it,
// else the list's master row. Lists are independent (there is no row order
// across lists). `nextRowAfterRemoval` queries rows lazily by index, touching
// only the rows it skips over.
//
// In this file: Types, then the functions others call (Constructors, Reads,
// Updates), then Internal, which only this file uses.

import { LevelPath, PersistentMap, RowId, type CellEditorStart, type ColId } from "../shared";

// ============================================================================
// Types
// ============================================================================

/** Where the cursor is, and the columns it remembers. By convention, only the functions here read its fields or make a new one. */
export type Cursor = {
  readonly location: CursorLocation;
  /** The edit open on the cursor's cell. Null unless the cursor is on a cell. */
  readonly edit: Edit | null;
  /** The id of the column the cursor last stood on, by level name. */
  readonly rememberedColIds: PersistentMap<string, ColId>;
};

/** Where the cursor is: nowhere, on a whole row, or on one cell of a row. */
export type CursorLocation =
  | { readonly at: "none" }
  | { readonly at: "row"; readonly rowId: RowId }
  | { readonly at: "cell"; readonly rowId: RowId; readonly colId: ColId };

/** An edit of the cursor's cell, from when its editor opens until it is saved or cancelled. */
export type Edit = {
  /** What a view shows of the edit: the same object for as long as it is open, whatever is typed. */
  readonly opened: OpenedEdit;
  /** What the cell showed when it opened. */
  readonly startValue: unknown;
  /** What the editor last said it holds. */
  readonly reported: EditReport;
};

export type OpenedEdit = {
  /** Names the edit in the commands about it. No two edits of a grid have the same. */
  readonly editId: number;
  /** What opened it. */
  readonly start: CellEditorStart;
};

/** What an editor holds. */
export type EditReport =
  /** Nothing to save: the user has changed nothing, or took the change back. */
  | { readonly kind: "nothing" }
  | { readonly kind: "value"; readonly value: unknown }
  /** Text that its column cannot parse. */
  | { readonly kind: "unparsed" };

/**
 * How a move treats the DOM: whether the cursor's cell takes keyboard focus or
 * focus stays where it is, and whether the cursor's cell or row is scrolled
 * into view or the scroll position is kept.
 */
export type Placement = { readonly focus: "take" | "keep"; readonly scroll: "reveal" | "keep" };

export type CursorChange =
  /** The cursor was put at `to`, from `from`; also when the two are the same place. */
  | {
      readonly kind: "placed";
      readonly from: CursorLocation;
      readonly to: CursorLocation;
      readonly placement: Placement;
    }
  /** The row the cursor is on has another id, `to`'s. It is the same row, so the cursor did not move. */
  | { readonly kind: "rowRenamed"; readonly from: CursorLocation; readonly to: CursorLocation }
  /** An edit opened on the cell, or the one that was open there ended. */
  | { readonly kind: "editOpened" | "editEnded"; readonly rowId: RowId; readonly colId: ColId };

/**
 * Describes a list's rows before a change, so `nextRowAfterRemoval` can search
 * outward from the removed row without reading the entire list.
 */
export type RowsAroundRemoval = {
  /** Total number of rows in the list before the change. */
  readonly rowCount: number;
  /** Zero-based index of the removed row (the cursor's own row, or its ancestor row in this list). */
  readonly removedRowIndex: number;
  /** Returns the row's id if the row at `rowIndex` remains listed after the change and can hold the cursor; otherwise `undefined`. */
  remainingRowIdAt(rowIndex: number): RowId | undefined;
};

/** Where the cursor should move when a row leaves its list: a remaining row in the list, or the list's master row (the root level has none). */
export type NextCursorRow = { readonly kind: "row"; readonly rowId: RowId } | { readonly kind: "masterRow" };

/** The next value, the same object when nothing it holds changed, and what changed. */
export type CursorTransition = { readonly cursor: Cursor; readonly changes: readonly CursorChange[] };

// ============================================================================
// Constructors
// ============================================================================

/** No cursor, and no column remembered. */
export function create(): Cursor {
  return { location: NO_LOCATION, edit: null, rememberedColIds: PersistentMap.empty() };
}

// ============================================================================
// Reads
// ============================================================================

/** Where the cursor is: the same object for as long as it stays there. */
export function locationOf(cursor: Cursor): CursorLocation {
  return cursor.location;
}

/** The edit open on the cursor's cell, or null. */
export function editOf(cursor: Cursor): Edit | null {
  return cursor.edit;
}

/** Returns true if `a` and `b` represent the same cursor location (both `"none"`, or the same row or cell). */
export function locationEquals(a: CursorLocation, b: CursorLocation): boolean {
  switch (a.at) {
    case "none":
      return b.at === "none";
    case "row":
      return b.at === "row" && a.rowId === b.rowId;
    case "cell":
      return b.at === "cell" && a.rowId === b.rowId && a.colId === b.colId;
  }
}

/**
 * Finds where the cursor should move when the row at `rows.removedRowIndex`
 * leaves its list: the next remaining row after it, else the nearest remaining
 * row before it, else the list's master row. Queries `remainingRowIdAt` lazily
 * so only skipped rows are inspected.
 */
export function nextRowAfterRemoval(rows: RowsAroundRemoval): NextCursorRow {
  for (let rowIndex = rows.removedRowIndex + 1; rowIndex < rows.rowCount; rowIndex++) {
    const rowId = rows.remainingRowIdAt(rowIndex);
    if (rowId !== undefined) return { kind: "row", rowId };
  }
  for (let rowIndex = Math.min(rows.removedRowIndex, rows.rowCount) - 1; rowIndex >= 0; rowIndex--) {
    const rowId = rows.remainingRowIdAt(rowIndex);
    if (rowId !== undefined) return { kind: "row", rowId };
  }
  return MASTER_ROW;
}

/**
 * Returns the column id to place the cursor in when entering `levelName`:
 * the column last used in that level (if it still exists), else the cursor's
 * current column (if `levelName` has it), else the level's first column, or
 * `undefined` if the level has no columns.
 */
export function colIdForLevel(
  cursor: Cursor,
  levelName: string,
  columns: readonly { readonly id: ColId }[],
): ColId | undefined {
  const hasColumn = (colId: ColId) => columns.some((column) => column.id === colId);
  const remembered = cursor.rememberedColIds.get(levelName);
  if (remembered !== undefined && hasColumn(remembered)) return remembered;
  const { location } = cursor;
  if (location.at === "cell" && hasColumn(location.colId)) return location.colId;
  return columns[0]?.id;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Moves the cursor to `to` (already validated by the caller) and records a
 * `placed` change. Moving to a cell also saves its column ID for that level.
 * Preserves the existing `Cursor` and `CursorLocation` object references when
 * nothing changed so callers can check reference equality (`===`). Throws
 * while an edit is open.
 */
export function moveTo(cursor: Cursor, to: CursorLocation, placement: Placement): CursorTransition {
  if (cursor.edit !== null) throw new Error("The cursor cannot move while an edit is open: end the edit first");
  const from = cursor.location;
  const location = locationEquals(from, to) ? from : to;
  const rememberedColIds =
    to.at === "cell"
      ? cursor.rememberedColIds.set(LevelPath.levelName(RowId.levelPath(to.rowId)), to.colId)
      : cursor.rememberedColIds;
  const next =
    location === from && rememberedColIds === cursor.rememberedColIds
      ? cursor
      : { location, edit: null, rememberedColIds };
  return { cursor: next, changes: [{ kind: "placed", from, to: location, placement }] };
}

/** Follows the row `rowIdBefore` to its new id, `rowIdAfter`, which a new row gets when it is saved. The cursor on any other row stays as it is. */
export function renameRow(cursor: Cursor, rowIdBefore: RowId, rowIdAfter: RowId): CursorTransition {
  const { location } = cursor;
  if (location.at === "none" || location.rowId !== rowIdBefore) return { cursor, changes: [] };
  const renamed: CursorLocation = { ...location, rowId: rowIdAfter };
  return { cursor: { ...cursor, location: renamed }, changes: [{ kind: "rowRenamed", from: location, to: renamed }] };
}

/** Opens the edit `editId` on the cursor's cell, which shows `startValue`. Throws when the cursor is on no cell, or an edit is open already. */
export function openEdit(
  cursor: Cursor,
  editId: number,
  start: CellEditorStart,
  startValue: unknown,
): CursorTransition {
  const { location, edit } = cursor;
  if (location.at !== "cell") throw new Error("An edit opens only on a cell, and the cursor is on none");
  if (edit !== null) throw new Error("An edit is open already: end it first");
  return {
    cursor: { ...cursor, edit: { opened: { editId, start }, startValue, reported: NOTHING_REPORTED } },
    changes: [{ kind: "editOpened", rowId: location.rowId, colId: location.colId }],
  };
}

/** Keeps what the editor of the open edit now holds. It records no change, as nothing shows it. Throws when no edit is open. */
export function reportEditValue(cursor: Cursor, report: EditReport): CursorTransition {
  if (cursor.edit === null) throw new Error("No edit is open to report a value of");
  return { cursor: { ...cursor, edit: { ...cursor.edit, reported: report } }, changes: [] };
}

/** Closes the open edit. The cursor stays on its cell. Throws when no edit is open. */
export function endEdit(cursor: Cursor): CursorTransition {
  const { location, edit } = cursor;
  if (edit === null || location.at !== "cell") throw new Error("No edit is open to end");
  return {
    cursor: { ...cursor, edit: null },
    changes: [{ kind: "editEnded", rowId: location.rowId, colId: location.colId }],
  };
}

// ============================================================================
// Internal
// ============================================================================

const NOTHING_REPORTED: EditReport = { kind: "nothing" };
const NO_LOCATION: CursorLocation = { at: "none" };
const MASTER_ROW: NextCursorRow = { kind: "masterRow" };
