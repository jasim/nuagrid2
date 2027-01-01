// Cursor state for a grid: tracks where the cursor sits (`none`, `row`, or
// `cell`), any open cell editor at that cell, and the last column ID visited
// in each level name.
//
// `Cursor` identifies its row by `RowId` alone (which already encodes the
// level path via `RowId.levelPath`) and stores any open `Edit` beside
// `location` rather than inside it, so reporting editor values does not change
// the `CursorLocation` reference.
//
// Boundary: this module does not check whether a row is listed, shown, or
// focusable (`parseInput` validates explicit moves and `GridDraft` relocates
// the cursor before removing or hiding its row). Callers must also end any
// open edit before calling `moveTo`, and supply a `Placement` specifying how
// the DOM should update focus and scroll position.
//
// Example lifecycle:
//
//   let cursor = Cursor.create();
//   cursor = Cursor.moveTo(cursor, { at: "cell", rowId, colId }, placement).cursor;
//   cursor = Cursor.openEdit(cursor, editId, { kind: "enter" }, "100").cursor;
//   cursor = Cursor.reportEditValue(cursor, { kind: "value", value: "200" }).cursor;
//   cursor = Cursor.endEdit(cursor).cursor;

import { LevelPath, PersistentMap, RowId, type CellEditorStart, type ColId, type PromiseId } from "../shared";

// ============================================================================
// Types
// ============================================================================

/**
 * Immutable cursor state for the grid. Read and update `Cursor` only through
 * the exported functions in this module.
 */
export type Cursor = {
  readonly location: CursorLocation;
  /** Open edit on the cursor's current cell, or `null` when no edit is open (always `null` unless `location.at === "cell"`). */
  readonly edit: Edit | null;
  /** Last visited `ColId` keyed by level name, so sibling levels of the same schema share remembered columns. Entries are never deleted, and levels without that column ignore the entry. */
  readonly rememberedColIds: PersistentMap<string, ColId>;
  /** The cell the range of highlighted cells began at. The cursor's cell is the range's other end. `null` when there is no range. */
  readonly rangeStart: CellLocation | null;
  /** The `focusRow` whose row is not loaded yet, or `null` when none waits. Any move of the cursor and any opened edit ends it. */
  readonly waitingMove: WaitingMove | null;
};

/** A move of the cursor to `rowId` that goes on when the level at `path` has its first rows. */
export type WaitingMove = {
  readonly rowId: RowId;
  /** The column to go to, or `null` for the one that the cursor was last in on that level. */
  readonly colId: ColId | null;
  /** The level that is waited for: the one of `rowId`, or one above it. */
  readonly path: LevelPath;
  readonly placement: Placement;
  /** Ended with a `FocusRowOutcome` once the move is over. */
  readonly promiseId: PromiseId;
};

/**
 * How a `focusRow` ended:
 * - `"found"`: the cursor is on the row.
 * - `"notThere"`: the level is loaded whole, and the row is not in it, or the row above has no details.
 * - `"cannotFind"`: the row is not on the loaded page, and the grid cannot know whether another page has it.
 * - `"failed"`: the rows could not be fetched, or the row is of a kind that cannot hold the cursor.
 * - `"cancelled"`: the cursor moved, an editor opened, another `focusRow` began, `cancelFocusRow` ran, or the level that was waited for got another query, closed or was hidden.
 * - `"disposed"`: the grid was disposed first.
 */
export type FocusRowOutcome = "found" | "notThere" | "cannotFind" | "failed" | "cancelled" | "disposed";

/** Where the cursor sits: nowhere, on a whole row, or on one cell of a row. */
export type CursorLocation =
  | { readonly at: "none" }
  | { readonly at: "row"; readonly rowId: RowId }
  | { readonly at: "cell"; readonly rowId: RowId; readonly colId: ColId };

/** A `CursorLocation` on one cell. */
export type CellLocation = Extract<CursorLocation, { readonly at: "cell" }>;

/** Active cell edit on the cursor's current cell, from `openEdit` until `endEdit`. */
export type Edit = {
  /** View-facing edit descriptor. Keeps the same object reference for the duration of the edit regardless of `reportEditValue` calls. */
  readonly opened: OpenedEdit;
  /** Cell value shown when the editor opened. */
  readonly startValue: unknown;
  /** Latest value state reported by the editor via `reportEditValue`. */
  readonly reported: EditReport;
};

/** Stable view descriptor for an open cell edit. */
export type OpenedEdit = {
  /** Unique ID identifying this edit in edit commands (`reportEditValue`, `commitEdit`, `cancelEdit`). */
  readonly editId: number;
  /** Gesture or command that opened the editor. */
  readonly start: CellEditorStart;
};

/** Latest value state reported by an open cell editor. */
export type EditReport =
  /** Nothing to commit (user has not changed the value or reverted it). */
  | { readonly kind: "nothing" }
  /** Parsed cell value ready to commit. */
  | { readonly kind: "value"; readonly value: unknown }
  /** Input text that the column could not parse. */
  | { readonly kind: "unparsed" };

/**
 * DOM focus and scroll instructions attached to a cursor placement:
 * - `focus`: `"take"` moves keyboard focus to the cursor target, while `"keep"` leaves focus where it is.
 * - `scroll`: `"reveal"` scrolls the target into view, while `"keep"` leaves scroll position unchanged.
 */
export type Placement = { readonly focus: "take" | "keep"; readonly scroll: "reveal" | "keep" };

/** Change emitted by a `Cursor` update for topic invalidation and DOM notices. */
export type CursorChange =
  /** Emitted on every `moveTo` call, including moves to the current location (because clicking an already-selected cell can still request focus). */
  | {
      readonly kind: "placed";
      readonly from: CursorLocation;
      readonly to: CursorLocation;
      readonly placement: Placement;
    }
  /** Emitted by `renameRow` when the cursor's row received a new server-assigned `RowId` without moving to a different row. */
  | { readonly kind: "rowRenamed"; readonly from: CursorLocation; readonly to: CursorLocation }
  /** Emitted when a range in the level at `path` was made, changed or ended. */
  | { readonly kind: "rangeChanged"; readonly path: LevelPath }
  /** Emitted when the `waitingMove` with `promiseId` is over. */
  | { readonly kind: "focusRowEnded"; readonly promiseId: PromiseId; readonly outcome: FocusRowOutcome }
  /** Emitted when a cell edit opens or ends on `(rowId, colId)`. */
  | { readonly kind: "editOpened" | "editEnded"; readonly rowId: RowId; readonly colId: ColId };

/**
 * Lazy description of a level's rows before a change, passed to
 * `nextRowAfterRemoval` so it inspects only the rows it skips over.
 */
export type RowsAroundRemoval = {
  /** Total number of rows in the list before the change. */
  readonly rowCount: number;
  /** Zero-based index of the removed row (the cursor's own row or its ancestor row in this list). */
  readonly removedRowIndex: number;
  /** Returns the row's `RowId` if the row at `rowIndex` still exists after the change and can hold the cursor, or `undefined` otherwise. */
  remainingRowIdAt(rowIndex: number): RowId | undefined;
};

/** Relocation target chosen by `nextRowAfterRemoval`: a surviving row in the same list, or the list's master row (the root level has none). */
export type NextCursorRow = { readonly kind: "row"; readonly rowId: RowId } | { readonly kind: "masterRow" };

/** Result of a `Cursor` update. `cursor` keeps its previous reference when its stored fields did not change. */
export type CursorTransition = { readonly cursor: Cursor; readonly changes: readonly CursorChange[] };

// ============================================================================
// Constructors
// ============================================================================

/** Creates a `Cursor` at `{ at: "none" }` with no open edit and no remembered columns. */
export function create(): Cursor {
  return {
    location: NO_LOCATION,
    edit: null,
    rememberedColIds: PersistentMap.empty(),
    rangeStart: null,
    waitingMove: null,
  };
}

// ============================================================================
// Reads
// ============================================================================

/** Returns the current `CursorLocation` (preserves object identity while unchanged). */
export function locationOf(cursor: Cursor): CursorLocation {
  return cursor.location;
}

/** Returns the currently open `Edit`, or `null` if no edit is open. */
export function editOf(cursor: Cursor): Edit | null {
  return cursor.edit;
}

/** Returns the cell the range of highlighted cells began at, or `null` when there is no range. */
export function rangeStartOf(cursor: Cursor): CellLocation | null {
  return cursor.rangeStart;
}

/** Returns the `focusRow` that waits for rows, or `null` when none does. */
export function waitingMoveOf(cursor: Cursor): WaitingMove | null {
  return cursor.waitingMove;
}

/** Returns `true` when `a` and `b` denote the same cursor location. */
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
 * Picks where the cursor should move when the row at `rows.removedRowIndex`
 * leaves its list: the next remaining focusable row after it, else the nearest
 * remaining focusable row before it, else `{ kind: "masterRow" }`. Queries
 * `remainingRowIdAt` lazily so only skipped rows are inspected.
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
 * Picks the `ColId` to use when entering `levelName`: the column last used in
 * `levelName` (if present in `columns`), else the cursor's current column (if
 * present in `columns`), else the first column in `columns`, or `undefined` if
 * `columns` is empty.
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
 * Places the cursor at `to` (pre-validated by the caller) and emits a
 * `"placed"` change with `placement`. Moving to a cell also records `to.colId`
 * in `rememberedColIds` for that level name. Ends the range, also when the
 * cursor is at `to` already, because a press on its cell does, and ends the
 * waiting move as `"cancelled"`. Preserves the previous `Cursor` and `CursorLocation` references when nothing changed. Throws
 * if an edit is currently open.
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
    location === from &&
    rememberedColIds === cursor.rememberedColIds &&
    cursor.rangeStart === null &&
    cursor.waitingMove === null
      ? cursor
      : { location, edit: null, rememberedColIds, rangeStart: null, waitingMove: null };
  return {
    cursor: next,
    changes: [
      { kind: "placed", from, to: location, placement },
      ...clearRange(cursor).changes,
      ...endWaitingMove(cursor, "cancelled").changes,
    ],
  };
}

/**
 * Moves the cursor to the cell `to` as the far end of a range. `rangeStart`
 * stays, or becomes the cell the cursor was on when there was no range. Throws if
 * the cursor is on no cell or an edit is open.
 */
export function extendRange(cursor: Cursor, to: CellLocation, placement: Placement): CursorTransition {
  if (cursor.location.at !== "cell") throw new Error("A range begins at a cell, and the cursor is on none");
  const rangeStart = cursor.rangeStart ?? cursor.location;
  const moved = moveTo({ ...cursor, rangeStart: null }, to, placement);
  return {
    cursor: { ...moved.cursor, rangeStart },
    changes: [...moved.changes, { kind: "rangeChanged", path: RowId.levelPath(to.rowId) }],
  };
}

/** Ends the range by emptying `rangeStart`. The cursor stays where it is. */
export function clearRange(cursor: Cursor): CursorTransition {
  const { rangeStart } = cursor;
  if (rangeStart === null) return { cursor, changes: [] };
  return {
    cursor: { ...cursor, rangeStart: null },
    changes: [{ kind: "rangeChanged", path: RowId.levelPath(rangeStart.rowId) }],
  };
}

/** Stores `move` as the one that waits. Throws if another waits, which the caller ends first so that its promise ends. */
export function startWaitingMove(cursor: Cursor, move: WaitingMove): CursorTransition {
  if (cursor.waitingMove !== null) throw new Error("A move waits already: end it first");
  return { cursor: { ...cursor, waitingMove: move }, changes: [] };
}

/** Makes the move that waits wait for the level at `path`. Throws if none waits. */
export function setWaitingMovePath(cursor: Cursor, path: LevelPath): CursorTransition {
  const { waitingMove } = cursor;
  if (waitingMove === null) throw new Error("No move waits");
  if (waitingMove.path === path) return { cursor, changes: [] };
  return { cursor: { ...cursor, waitingMove: { ...waitingMove, path } }, changes: [] };
}

/** Ends the move that waits with `outcome` and leaves the cursor where it is. Returns unchanged when none waits. */
export function endWaitingMove(cursor: Cursor, outcome: FocusRowOutcome): CursorTransition {
  const { waitingMove } = cursor;
  if (waitingMove === null) return { cursor, changes: [] };
  return {
    cursor: { ...cursor, waitingMove: null },
    changes: [{ kind: "focusRowEnded", promiseId: waitingMove.promiseId, outcome }],
  };
}

/**
 * Updates the `rowId` of the cursor and of the cell the range began at from
 * `rowIdBefore` to `rowIdAfter` (used when a saved draft receives its server
 * key). Emits `"rowRenamed"` when the cursor is on that row, and
 * `"rangeChanged"` when the range began there. Returns unchanged if neither is.
 */
export function renameRow(cursor: Cursor, rowIdBefore: RowId, rowIdAfter: RowId): CursorTransition {
  const { location, rangeStart } = cursor;
  let next = cursor;
  const changes: CursorChange[] = [];
  if (location.at !== "none" && location.rowId === rowIdBefore) {
    const renamed: CursorLocation = { ...location, rowId: rowIdAfter };
    next = { ...next, location: renamed };
    changes.push({ kind: "rowRenamed", from: location, to: renamed });
  }
  if (rangeStart?.rowId === rowIdBefore) {
    next = { ...next, rangeStart: { ...rangeStart, rowId: rowIdAfter } };
    changes.push({ kind: "rangeChanged", path: RowId.levelPath(rowIdAfter) });
  }
  return { cursor: next, changes };
}

/** Opens an edit with `editId`, `start`, and `startValue` on the cursor's current cell, ends the waiting move as `"cancelled"`, and emits `"editOpened"`. Throws if the cursor is not on a cell or if an edit is already open. */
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
    cursor: {
      ...cursor,
      edit: { opened: { editId, start }, startValue, reported: NOTHING_REPORTED },
      waitingMove: null,
    },
    changes: [
      { kind: "editOpened", rowId: location.rowId, colId: location.colId },
      ...endWaitingMove(cursor, "cancelled").changes,
    ],
  };
}

/** Stores `report` on the currently open edit without emitting any `CursorChange` (intermediate editor text is not shown in row views). Throws if no edit is open. */
export function reportEditValue(cursor: Cursor, report: EditReport): CursorTransition {
  if (cursor.edit === null) throw new Error("No edit is open to report a value of");
  return { cursor: { ...cursor, edit: { ...cursor.edit, reported: report } }, changes: [] };
}

/** Closes the open edit, leaving the cursor on its cell, and emits `"editEnded"`. Throws if no edit is open. */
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
