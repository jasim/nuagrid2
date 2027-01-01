// Stage 2 of `transition`: validates a `TimelyInput` against the post-edit
// `DraftGridState` (after `parseEdit` and `draft.endEdit`) and produces zero or
// more `CheckedInput` steps, or returns a `GridRefusal`. This module mutates
// nothing.
//
// Each validated target (`OpenLevel`, `ExpandableRow`, `CursorDestination`,
// `EditableCell`, `WritableCell`, etc.) carries an unexported symbol brand
// constructed only in this file, proving the target exists and satisfies all
// preconditions in `state`. Because `perform` accepts only `CheckedInput`, it
// can execute every step without re-validating or refusing.
//
// Any edit still open during `parseInput` was kept by `parseEdit` (for example
// a click or `moveCursor` targeting the cell already being edited), so cursor
// move and `openEdit` handlers treat an already-open edit on that cell as a
// no-op. Loaded rows in hidden levels or under collapsed rows can still be
// written, expanded, or collapsed, while `CursorDestination` and `EditableCell`
// require the target row to be listed in a shown level.

import { cellRangeOf, editableCellsOfRange, rangeEndInDirection, type RangeDirection } from "../cell-range";
import { Cursor, type CellLocation, type CursorLocation, type EditReport, type Placement } from "../cursor";
import { DataSync } from "../data-sync";
import type { EffectResult, GridEffect } from "../effects";
import { ListedRows } from "../listed-rows";
import { isLevelShown, rowIdOfRunEnd, wrappedCursorMove, type RunDirection } from "../movement";
import { OpenLevels, type ColumnStructure, type MountedRange } from "../open-levels";
import {
  canActivateRow,
  canEditStartOn,
  canHighlightCellRange,
  canHoldCursor,
  capabilitiesFor,
  cellActivationOf,
  Expansion,
  isCellEditable,
  isEmptyCellValue,
  LevelPath,
  RowId,
  SelectedRows,
  type CellActivation,
  type CellActivationContext,
  type CellEditorStart,
  type ColId,
  type CommitTarget,
  type DraftRow,
  type LevelRow,
  type NavigationDirection,
  type PageRequest,
  type Query,
  type RowKey,
  type RowNode,
} from "../shared";
import type { DraftGridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";
import { meaningsOfKey, type KeyCommand, type KeyMeaning } from "./key-map";
import { isQueryOrPageUnchanged, type TimelyInput } from "./parse-edit";

// ============================================================================
// Types
// ============================================================================

/** Pre-validated transition step carrying branded target references so `perform` cannot refuse. */
export type CheckedInput =
  | { readonly kind: "setDetailsExpanded"; readonly row: ExpandableRow<"details">; readonly isExpanded: boolean }
  /** `level: null` applies to every level. */
  | { readonly kind: "setAllDetailsExpanded"; readonly level: OpenLevel | null; readonly areExpanded: boolean }
  | { readonly kind: "setRowExpanded"; readonly row: ExpandableRow<"rows">; readonly isExpanded: boolean }
  /** `level: null` applies to every level. */
  | { readonly kind: "setAllRowsExpanded"; readonly level: OpenLevel | null; readonly areExpanded: boolean }
  | { readonly kind: "refetchWhenShown"; readonly level: OpenLevel }
  | { readonly kind: "refetchImmediate"; readonly level: OpenableLevel }
  /** `query` differs from the one `level` has. */
  | { readonly kind: "setQuery"; readonly level: OpenLevel; readonly query: Query }
  /** `page` has a whole number from 1, and is not the page `level` has. */
  | { readonly kind: "setPage"; readonly level: OpenLevel; readonly page: PageRequest }
  /** `level` is of a grid whose renderer reports its mounted rows. */
  | { readonly kind: "setMountedRows"; readonly level: OpenLevel; readonly rows: MountedRange }
  /** Every cell belongs to a loaded writable row in `level` that is not currently saving. */
  | { readonly kind: "writeCells"; readonly level: OpenLevel; readonly cells: readonly WritableCell[] }
  | { readonly kind: "addDraft"; readonly level: DraftableLevel; readonly values: DraftRow["values"] }
  | { readonly kind: "submitDraft"; readonly draft: SubmittableDraft }
  /** Deduplicated removable rows in `level`, none currently saving. */
  | { readonly kind: "removeRows"; readonly level: OpenLevel; readonly rows: readonly RemovableRow[] }
  | { readonly kind: "retryWrite"; readonly write: RetryableWrite }
  | { readonly kind: "cancelWrite"; readonly write: CancellableWrite }
  | { readonly kind: "dispose" }
  /** `to: null` clears the cursor. Pointer `press` commands also validate into this step. */
  | { readonly kind: "moveCursor"; readonly to: CursorDestination | null; readonly placement: Placement }
  /** The schema has the level of `rowId`, and `colId` in it unless that is `null`. Whether the row is there is found out on the way, in `focus-row.ts`. */
  | {
      readonly kind: "focusRow";
      readonly rowId: RowId;
      readonly colId: ColId | null;
      readonly placement: Placement;
    }
  | { readonly kind: "cancelFocusRow" }
  /** Directional cursor move whose exact destination is computed by `movement/` during `perform`. */
  | {
      readonly kind: "moveCursorInDirection";
      readonly direction: NavigationDirection;
      readonly pageRowCount: number;
      readonly placement: Placement;
    }
  /** Makes `to` the end of the range that the cursor is on. The cursor is on a cell of the same level. */
  | { readonly kind: "extendRange"; readonly to: CellLocation; readonly placement: Placement }
  | { readonly kind: "clearRange" }
  /** Every row is listed, in a shown level whose rows can be selected, and `ListedRows.isSelectable` allows it. */
  | { readonly kind: "setRowsSelected"; readonly rowIds: readonly RowId[]; readonly areSelected: boolean }
  /** Selects `rowIds`, each of which is as for `setRowsSelected`, and deselects every other row of the grid. */
  | { readonly kind: "selectOnlyRows"; readonly rowIds: readonly RowId[] }
  /** The next run of selected rows starts at `rowId`. */
  | { readonly kind: "setRowSelectionStart"; readonly rowId: RowId }
  /** Opens a cell editor on `cell` (when moving from another cell, a `moveCursor` step precedes this step). */
  | { readonly kind: "openEdit"; readonly cell: EditableCell; readonly start: CellEditorStart }
  /** `activation` is the action of a cell, by `cellActivationOf`, and `context` is that cell. */
  | { readonly kind: "activateCell"; readonly activation: CellActivation; readonly context: CellActivationContext }
  /** `canActivateRow` allows `row`, which is in the level at `path`. */
  | { readonly kind: "activateRow"; readonly row: LevelRow; readonly path: LevelPath }
  /** Reports a value update for the currently open edit. */
  | { readonly kind: "reportEditValue"; readonly report: EditReport }
  /** Result of an effect still active in `state.effects`. */
  | { readonly kind: "result"; readonly effect: GridEffect; readonly result: EffectResult };

/**
 * Result of `parseInput`:
 * - `ok: true`: ordered list of `CheckedInput` steps to run (empty for an
 *   unbound key or a command already completed by `endEdit`, or multiple steps
 *   for a move followed by `openEdit`). `isConsumed` is set only for `"pressKey"`,
 *   and `settled` only for a `"setQuery"` or `"setPage"` that changes nothing.
 * - `ok: false`: the command is refused with `refusal`.
 */
export type ParseInputResult =
  | {
      readonly ok: true;
      readonly inputs: readonly CheckedInput[];
      readonly isConsumed?: boolean;
      readonly settled?: "unchanged";
    }
  | { readonly ok: false; readonly refusal: GridRefusal };

/** Branded reference to a level currently open in `state.openLevels`. */
export type OpenLevel = { readonly path: LevelPath; readonly [openLevel]: true };

/** Branded reference to a level that is already open, or declared in the schema under a loaded row that can expand details. */
export type OpenableLevel = { readonly path: LevelPath; readonly [openableLevel]: true };

/** Branded reference to a loaded row that can expand either its detail levels (`"details"`) or outline child rows (`"rows"`). */
export type ExpandableRow<Expands extends "details" | "rows"> = LoadedRow & {
  readonly expands: Expands;
  readonly [expandableRow]: true;
};

/** Branded reference to a listed row in a shown level that can hold the cursor on `colId` (or on the whole row when `colId` is `null`). */
export type CursorDestination = LoadedRow & { readonly colId: ColId | null; readonly [cursorDestination]: true };

/** Branded reference to a `CursorDestination` cell that the user can edit, carrying its current displayed `value`. */
export type EditableCell = CursorDestination & {
  readonly colId: ColId;
  readonly value: unknown;
  readonly [editableCell]: true;
};

/** Branded reference to an open level that accepts new draft rows (has an entry row). */
export type DraftableLevel = OpenLevel & { readonly [draftableLevel]: true };

/** Branded reference to a draft row (not the entry row) that is unsubmitted or failed and not currently saving. */
export type SubmittableDraft = {
  readonly path: LevelPath;
  readonly rowKey: RowKey;
  readonly [submittableDraft]: true;
};

/** Branded reference to a loaded selectable row (not the entry row, not currently saving) with its current `rowValues`. */
export type RemovableRow = {
  readonly rowKey: RowKey;
  readonly rowValues: RowNode["values"];
  readonly [removableRow]: true;
};

/** Branded reference to a writable cell on a loaded row (not currently saving) in a writable open level, with the value to write and current `rowValues`. */
export type WritableCell = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  readonly rowValues: RowNode["values"];
  readonly [writableCell]: true;
};

/** Branded reference to a failed (`"refused"` or `"unclear"`) write in `DataSync`. */
export type RetryableWrite = { readonly path: LevelPath; readonly writeId: number; readonly [retryableWrite]: true };

/** Branded reference to a non-`"sent"` write in `DataSync` (draft, queued, or failed). */
export type CancellableWrite = {
  readonly path: LevelPath;
  readonly writeId: number;
  readonly [cancellableWrite]: true;
};

// ============================================================================
// Reads
// ============================================================================

/** Validates `input` against `state` (after `draft.endEdit`), returning either `CheckedInput` steps or a `GridRefusal`. */
export function parseInput(state: DraftGridState, input: TimelyInput): ParseInputResult {
  return input.kind === "result" ? checkedAs(input) : parseCommand(state, input.command);
}

// ============================================================================
// Internal
// ============================================================================

/** Branded reference to a row loaded in an open level (listed or hidden). */
type LoadedRow = { readonly rowId: RowId; readonly [loadedRow]: true };

function parseCommand(state: DraftGridState, command: GridCommand): ParseInputResult {
  switch (command.do) {
    case "dispose":
      return checkedAs({ kind: "dispose" });
    case "refetchWhenShown":
      return parseRefetchWhenShown(state, command);
    case "refetchImmediate":
      return parseRefetchImmediate(state, command.path);
    case "setQuery":
      return parseSetQuery(state, command);
    case "setPage":
      return parseSetPage(state, command);
    case "setMountedRows":
      return parseSetMountedRows(state, command);
    case "setDetailsExpanded":
      return parseSetDetailsExpanded(state, command);
    case "setRowExpanded":
      return parseSetRowExpanded(state, command);
    case "setAllRowsExpanded":
      return parseSetAllRowsExpanded(state, command);
    case "writeCells":
      return parseWriteCells(state, command);
    case "addDraft":
      return parseAddDraft(state, command);
    case "submitDraft":
      return parseSubmitDraft(state, command);
    case "removeRows":
      return parseRemoveRows(state, command);
    case "retryWrite":
      return parseRetryWrite(state, command);
    case "cancelWrite":
      return parseCancelWrite(state, command);
    case "moveCursor":
      return parseMoveCursor(state, command);
    case "focusRow":
      return parseFocusRow(state, command);
    case "cancelFocusRow":
      return checkedAs({ kind: "cancelFocusRow" });
    case "press":
      return parsePress(state, command);
    case "openEdit":
      return parseOpenEdit(state, command);
    case "reportEditValue":
      return checkedAs({ kind: "reportEditValue", report: command.report });
    case "commitEdit":
      return parseStepAfterEdit(command.then ?? "stay");
    case "cancelEdit":
      return checkedAs();
    case "pressKey":
      return parseKey(state, command);
    case "setAllDetailsExpanded":
      return parseSetAllDetailsExpanded(state, command);
    case "extendRange":
      return parseExtendRange(state, command);
    case "setRowsSelected":
      return parseSetRowsSelected(state, command);
    case "setAllRowsSelected":
      return parseSetAllRowsSelected(state, command);
    case "pressRow":
      return parsePressRow(state, command);
    case "toggleRowSelected":
      return parseToggleRowSelected(state, command);
    case "activateRow":
      return parseActivateRow(state, command);
  }
}

// The mark of each kind of reference. None is exported.
const openLevel: unique symbol = Symbol("openLevel");
const openableLevel: unique symbol = Symbol("openableLevel");
const loadedRow: unique symbol = Symbol("loadedRow");
const expandableRow: unique symbol = Symbol("expandableRow");
const cursorDestination: unique symbol = Symbol("cursorDestination");
const editableCell: unique symbol = Symbol("editableCell");
const draftableLevel: unique symbol = Symbol("draftableLevel");
const submittableDraft: unique symbol = Symbol("submittableDraft");
const removableRow: unique symbol = Symbol("removableRow");
const writableCell: unique symbol = Symbol("writableCell");
const retryableWrite: unique symbol = Symbol("retryableWrite");
const cancellableWrite: unique symbol = Symbol("cancellableWrite");

/** A press takes focus, also when the cursor is there already, and scrolls nothing: the cell is under the pointer. */
const PRESS_PLACEMENT: Placement = { focus: "take", scroll: "keep" };

/** Keyboard moves focus the cursor's destination cell or row and scroll it into view. */
const KEY_PLACEMENT: Placement = { focus: "take", scroll: "reveal" };

const KEY_NOT_CONSUMED: ParseInputResult = { ok: true, inputs: [], isConsumed: false };

/** The level has the query or the page that the command names, so there is nothing to fetch. */
const UNCHANGED: ParseInputResult = { ok: true, inputs: [], settled: "unchanged" };

/**
 * Validates a `"pressKey"` command by trying each candidate `KeyMeaning` from
 * `meaningsOfKey` in order and accepting the first one the cursor's cell or
 * row supports:
 * - Movement keys are always consumed (`isConsumed: true`) so the browser does
 *   not scroll the page even if the cursor stays put.
 * - Expansion keys are consumed only when the row can expand, and Enter/Space
 *   only when `isAtExpansionControl` is true (with Space on an expansion-control
 *   cell always consumed as a no-op so it never types a space there).
 * - Keys that extend the range or clear its cells are always consumed on a cell,
 *   and the key that ends the range only when there is one. Where the grid has no
 *   ranges, a key that would extend one moves the cursor.
 * - The key that selects rows is consumed only when one of the rows can be selected.
 * - Keys that extend the run of selected rows are consumed only in such a grid. There a
 *   key that moves the cursor also selects the row that the cursor comes to.
 * - Edit-opening keys are consumed only when the cell is editable and its
 *   column's `startsOn` includes that gesture.
 * - Keys that run the cell's action are consumed only when `cellActivationOf` has
 *   one for the row.
 * - The key that opens the row is consumed only in a level whose `activatesRowsOn`
 *   includes `"enter"`, on a row that `canActivateRow` allows.
 */
function parseKey(state: DraftGridState, command: KeyCommand): ParseInputResult {
  const location = Cursor.locationOf(state.cursor);
  for (const meaning of meaningsOfKey(command, location.at)) {
    const inputs = inputsOfKeyMeaning(state, location, meaning, command.pageRowCount);
    if (inputs !== undefined) return { ok: true, inputs, isConsumed: true };
  }
  return KEY_NOT_CONSUMED;
}

/** What a key that means `meaning` does with the cursor at `location`, or undefined when its cell or row cannot do that. */
function inputsOfKeyMeaning(
  state: DraftGridState,
  location: CursorLocation,
  meaning: KeyMeaning,
  pageRowCount: number,
): readonly CheckedInput[] | undefined {
  switch (meaning.kind) {
    case "moveCursor": {
      const selecting =
        state.interactionMode === "row" && moveAndSelectInputsOf(state, location, meaning.direction, pageRowCount);
      if (selecting) return selecting;
      return [{ kind: "moveCursorInDirection", direction: meaning.direction, pageRowCount, placement: KEY_PLACEMENT }];
    }
    case "extendRowSelection":
      return location.at === "row" && state.interactionMode === "row"
        ? extendRowSelectionInputsOf(state, location.rowId, meaning.direction, pageRowCount)
        : undefined;
    case "extendRange":
      if (location.at !== "cell") return undefined;
      return canHighlightCellRange(state)
        ? extendRangeInputsOf(state, location, meaning.direction, pageRowCount)
        : [{ kind: "moveCursorInDirection", direction: meaning.direction, pageRowCount, placement: KEY_PLACEMENT }];
    case "clearCells":
      return location.at === "cell" ? clearCellsInputsOf(state, location) : undefined;
    case "clearRange":
      return Cursor.rangeStartOf(state.cursor) === null ? undefined : [{ kind: "clearRange" }];
    case "toggleRowsSelected":
      return location.at === "none" ? undefined : toggleRowsSelectedInputsOf(state, location.rowId);
    case "moveCursorAndOpenEdit": {
      const move = wrappedCursorMove(state, meaning.direction, pageRowCount);
      const reached = destinationAt(state, move.kind === "to" ? move.location : location);
      if (reached === undefined) return undefined;
      return [
        { kind: "moveCursor", to: reached, placement: KEY_PLACEMENT },
        ...(openEditInputsOf(state, reached, { kind: "tab" }) ?? []),
      ];
    }
    case "openEdit": {
      const destination = destinationAt(state, location);
      return destination && openEditInputsOf(state, destination, meaning.start);
    }
    case "activateCell":
      return location.at === "cell" ? activateCellInputsOf(state, location) : undefined;
    case "activateRow":
      return location.at === "none" ? undefined : activateRowInputsOf(state, location.rowId);
    case "toggleExpansion":
      return location.at !== "none" && isAtExpansionControl(state, location)
        ? expansionInputsOf(state, location.rowId, "toggle")
        : undefined;
    case "setExpanded":
      return location.at === "none" ? undefined : expansionInputsOf(state, location.rowId, meaning.isExpanded);
    case "doNothingAtExpansionControl":
      return location.at === "cell" && isAtExpansionControl(state, location) ? [] : undefined;
  }
}

/** Returns `true` when Enter or Space operates the expansion control at `location` (anywhere on a row with `expansion === "row"`, or on a cell whose column sets `hasExpansionControl`). */
function isAtExpansionControl(state: DraftGridState, location: Exclude<CursorLocation, { at: "none" }>): boolean {
  const { rowId } = location;
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  const row = rows && ListedRows.byId(rows, rowId);
  if (row && capabilitiesFor(row.kind).expansion === "row") return true;
  return location.at === "cell" && (columnOf(state, rowId, location.colId)?.hasExpansionControl ?? false);
}

/** Builds the run of the action of the cell at `location`, or returns `undefined` when it has none. */
function activateCellInputsOf(
  state: DraftGridState,
  { rowId, colId }: CellLocation,
): readonly CheckedInput[] | undefined {
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, rowId);
  const column = columnOf(state, rowId, colId);
  const activation = row && column && cellActivationOf(row, column);
  return activation && [{ kind: "activateCell", activation, context: { value: row.values[colId], row, path } }];
}

/** Builds the opening of the row `rowId`, or returns `undefined` when Enter opens no rows of its level or the row cannot be opened. */
function activateRowInputsOf(state: DraftGridState, rowId: RowId): readonly CheckedInput[] | undefined {
  const path = RowId.levelPath(rowId);
  if (!OpenLevels.canActivateRowsOn(state.openLevels, path, "enter")) return undefined;
  const row = activatableRowOf(state, rowId);
  return typeof row === "string" ? undefined : [{ kind: "activateRow", row, path }];
}

/** Builds the expansion command for `rowId`, preferring outline child rows (`"rows"`) over detail levels (`"details"`), or returns `undefined` if `rowId` cannot expand either. */
function expansionInputsOf(
  state: DraftGridState,
  rowId: RowId,
  to: "toggle" | boolean,
): readonly CheckedInput[] | undefined {
  const isExpandedAfter = (expansion: Expansion) => (to === "toggle" ? !Expansion.isExpanded(expansion, rowId) : to);
  const parent = expandableRowOf(state, rowId, "rows");
  if (typeof parent !== "string")
    return [{ kind: "setRowExpanded", row: parent, isExpanded: isExpandedAfter(state.rowExpansion) }];
  const master = expandableRowOf(state, rowId, "details");
  if (typeof master !== "string")
    return [{ kind: "setDetailsExpanded", row: master, isExpanded: isExpandedAfter(state.detailsExpansion) }];
  return undefined;
}

/** Builds the move of the range's end from `location` in `direction`, or nothing when it is at the edge. */
function extendRangeInputsOf(
  state: DraftGridState,
  location: CellLocation,
  direction: RangeDirection,
  pageRowCount: number,
): readonly CheckedInput[] {
  const to = rangeEndInDirection(state, location, direction, pageRowCount);
  return Cursor.locationEquals(location, to) ? [] : [{ kind: "extendRange", to, placement: KEY_PLACEMENT }];
}

/** Builds the write that empties the cells of the range, without those that are empty and those whose column may not be, or nothing when none is left. */
function clearCellsInputsOf(state: DraftGridState, { rowId }: CellLocation): readonly CheckedInput[] {
  const level = openLevelOf(state, RowId.levelPath(rowId));
  const cells = editableCellsOfRange(state)
    .filter((cell) => !isEmptyCellValue(cell.value))
    .filter((cell) => !columnOf(state, cell.rowId, cell.colId)?.isBackspaceCellClearDisabled)
    .map(({ rowId, colId, rowValues }): WritableCell => {
      return { rowKey: RowId.rowKey(rowId), colId, value: null, rowValues, [writableCell]: true };
    });
  return level && cells.length > 0 ? [{ kind: "writeCells", level, cells }] : [];
}

/** Builds the selection of the rows of the range, or of the cursor's row `rowId`, or their deselection when all are selected. Returns `undefined` when none can be selected. Where one row can be selected at once it is the cursor's. */
function toggleRowsSelectedInputsOf(state: DraftGridState, rowId: RowId): readonly CheckedInput[] | undefined {
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  if (rows === undefined) return undefined;
  const position = ListedRows.positionOf(rows, rowId);
  const range = state.rowSelection === "multiple" ? cellRangeOf(state) : null;
  const { from, to } = range ?? { from: position, to: position + 1 };
  const rowIds = selectableRowIdsBetween(state, path, from, to);
  if (rowIds.length === 0) return undefined;
  const isEverySelected = rowIds.every((each) => SelectedRows.isSelected(state.selectedRows, each));
  return [isEverySelected ? { kind: "setRowsSelected", rowIds, areSelected: false } : selectRowsInputOf(state, rowIds)];
}

/** Builds the move from `location` to the row that `direction` leads to, and the selection of that row, or returns `undefined` when it leads to the pager or the grid has no row. */
function moveAndSelectInputsOf(
  state: DraftGridState,
  location: CursorLocation,
  direction: NavigationDirection,
  pageRowCount: number,
): readonly CheckedInput[] | undefined {
  const move = wrappedCursorMove(state, direction, pageRowCount);
  if (move.kind === "toPager") return undefined;
  const to = destinationAt(state, move.kind === "to" ? move.location : location);
  return to && selectRowAloneInputsOf(state, to, KEY_PLACEMENT);
}

/** Builds the move of the cursor to the row `to`, which is then the one selected row and the start of a run. A heading or a total only takes the cursor, and leaves no row selected. */
function selectRowAloneInputsOf(
  state: DraftGridState,
  to: CursorDestination,
  placement: Placement,
): readonly CheckedInput[] {
  return [
    { kind: "moveCursor", to, placement },
    { kind: "selectOnlyRows", rowIds: selectableRowIdsFrom(state, to.rowId, to.rowId) },
    { kind: "setRowSelectionStart", rowId: to.rowId },
  ];
}

/** Builds the move of the cursor to the row `to`, and the selection of the run that ends there and of no other row. With no start the run begins at the cursor, or is `to` alone when the cursor is in another level. It is `to` alone as well where one row can be selected at once. */
function selectRunInputsOf(
  state: DraftGridState,
  to: CursorDestination,
  placement: Placement,
): readonly CheckedInput[] {
  if (state.rowSelection === "single") return selectRowAloneInputsOf(state, to, placement);
  const path = RowId.levelPath(to.rowId);
  const location = Cursor.locationOf(state.cursor);
  const cursorRowId = location.at !== "none" && RowId.levelPath(location.rowId) === path ? location.rowId : to.rowId;
  const start = rowSelectionStartIn(state, path) ?? cursorRowId;
  return [
    { kind: "moveCursor", to, placement },
    { kind: "selectOnlyRows", rowIds: selectableRowIdsFrom(state, start, to.rowId) },
    { kind: "setRowSelectionStart", rowId: start },
  ];
}

/** Builds the run of selected rows whose end goes from the cursor's row `rowId` in `direction`. It stays in its level and stops at the edges. */
function extendRowSelectionInputsOf(
  state: DraftGridState,
  rowId: RowId,
  direction: RunDirection,
  pageRowCount: number,
): readonly CheckedInput[] | undefined {
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  const endRowId = rows && rowIdOfRunEnd(rows, rowId, direction, pageRowCount);
  const to = endRowId && destinationAt(state, { at: "row", rowId: endRowId });
  return to && selectRunInputsOf(state, to, KEY_PLACEMENT);
}

/** The row that a run of selected rows in the level at `path` starts at, or null when that row is of another level or no longer selected, as when it left the list. */
function rowSelectionStartIn({ rowSelectionStart, selectedRows }: DraftGridState, path: LevelPath): RowId | null {
  if (rowSelectionStart === null || RowId.levelPath(rowSelectionStart) !== path) return null;
  return SelectedRows.isSelected(selectedRows, rowSelectionStart) ? rowSelectionStart : null;
}

/** The rows from `start` to `end`, of one level and whichever is above, that can be selected. */
function selectableRowIdsFrom(state: DraftGridState, start: RowId, end: RowId): readonly RowId[] {
  const rows = state.rowsByLevel.get(RowId.levelPath(end));
  if (rows === undefined) return [];
  const positions = [ListedRows.positionOf(rows, start), ListedRows.positionOf(rows, end)];
  return selectableRowIdsBetween(state, RowId.levelPath(end), Math.min(...positions), Math.max(...positions) + 1);
}

/** Returns the rows at positions `[from, to)` of the level at `path` that can be selected, in listed order. */
function selectableRowIdsBetween(state: DraftGridState, path: LevelPath, from: number, to: number): readonly RowId[] {
  const rows = state.rowsByLevel.get(path);
  if (rows === undefined || !OpenLevels.areRowsSelectable(state.openLevels, path)) return [];
  return ListedRows.selectableRowIdsBetween(rows, from, to);
}

/** Builds the selection of `rowIds`: beside the rows that are selected, or in place of them where one row can be selected at once, and then `rowIds` has at most one. */
function selectRowsInputOf({ rowSelection }: DraftGridState, rowIds: readonly RowId[]): CheckedInput {
  return rowSelection === "single" && rowIds.length > 0
    ? { kind: "selectOnlyRows", rowIds }
    : { kind: "setRowsSelected", rowIds, areSelected: true };
}

function parsePress(
  state: DraftGridState,
  { rowId, colId, isDouble }: Extract<GridCommand, { do: "press" }>,
): ParseInputResult {
  const to = cursorDestinationOf(state, rowId, colId);
  if (typeof to === "string") return refuse(to);
  if (isEditOpen(state)) return checkedAs();
  const opening = isDouble ? openEditInputsOf(state, to, { kind: "doubleClick" }) : undefined;
  return checkedAs({ kind: "moveCursor", to, placement: PRESS_PLACEMENT }, ...(opening ?? []));
}

function parseExtendRange(
  state: DraftGridState,
  { rowId, colId }: Extract<GridCommand, { do: "extendRange" }>,
): ParseInputResult {
  if (state.interactionMode === "cell" && state.cellSelection === "single") return refuse("selectsOneCell");
  const location = Cursor.locationOf(state.cursor);
  if (location.at !== "cell" || RowId.levelPath(location.rowId) !== RowId.levelPath(rowId))
    return refuse("noRangeStart");
  const to = cursorDestinationOf(state, rowId, colId);
  if (typeof to === "string") return refuse(to);
  if (isEditOpen(state)) return checkedAs();
  return checkedAs({ kind: "extendRange", to: { at: "cell", rowId, colId }, placement: PRESS_PLACEMENT });
}

function parseMoveCursor(
  state: DraftGridState,
  { to, focus = "take", scroll = "reveal" }: Extract<GridCommand, { do: "moveCursor" }>,
): ParseInputResult {
  if (to === null) return checkedAs({ kind: "moveCursor", to: null, placement: { focus, scroll } });
  const destination = cursorDestinationOf(state, to.rowId, to.colId ?? null);
  if (typeof destination === "string") return refuse(destination);
  if (isEditOpen(state)) return checkedAs();
  return checkedAs({ kind: "moveCursor", to: destination, placement: { focus, scroll } });
}

function parseFocusRow(
  state: DraftGridState,
  { rowId, colId: askedColId, focus = "take", scroll = "reveal" }: Extract<GridCommand, { do: "focusRow" }>,
): ParseInputResult {
  if (!OpenLevels.isInSchema(state.openLevels, RowId.levelPath(rowId))) return refuse("noSuchLevel");
  const colId = state.interactionMode === "row" ? null : (askedColId ?? null);
  if (colId !== null && !columnOf(state, rowId, colId)) return refuse("noSuchColumn");
  return checkedAs({ kind: "focusRow", rowId, colId, placement: { focus, scroll } });
}

/** What is left of a `commitEdit` once its edit has ended. A target is never a page, so the length of one is not used. */
function parseStepAfterEdit(target: CommitTarget): ParseInputResult {
  if (target === "stay") return checkedAs();
  return checkedAs({
    kind: "moveCursorInDirection",
    direction: target,
    pageRowCount: 1,
    placement: KEY_PLACEMENT,
  });
}

/** With no `at`, the cell is the cursor's, and the cursor stays. */
function parseOpenEdit(
  state: DraftGridState,
  { at, start }: Extract<GridCommand, { do: "openEdit" }>,
): ParseInputResult {
  const location = Cursor.locationOf(state.cursor);
  const to = at ? cursorDestinationOf(state, at.rowId, at.colId) : destinationAt(state, location);
  if (typeof to === "string") return refuse(to);
  const cell = to && editableCellOf(state, to);
  if (!cell) return refuse("notEditable");
  if (isEditOpen(state)) return checkedAs();
  const opening: CheckedInput = { kind: "openEdit", cell, start };
  const isThere = Cursor.locationEquals(location, { at: "cell", rowId: cell.rowId, colId: cell.colId });
  return isThere ? checkedAs(opening) : checkedAs({ kind: "moveCursor", to: cell, placement: KEY_PLACEMENT }, opening);
}

/** The opening of an editor on the cell at `destination` by the user's `start`, or undefined when the cell cannot be edited or its column does not start on that. It is empty for a cell whose editor is open. */
function openEditInputsOf(
  state: DraftGridState,
  destination: CursorDestination,
  start: CellEditorStart,
): readonly CheckedInput[] | undefined {
  const cell = editableCellOf(state, destination);
  const column = cell && columnOf(state, cell.rowId, cell.colId);
  if (!column || !canEditStartOn(column, start.kind)) return undefined;
  return isEditOpen(state) ? [] : [{ kind: "openEdit", cell, start }];
}

function parseRefetchWhenShown(
  state: DraftGridState,
  { path }: Extract<GridCommand, { do: "refetchWhenShown" }>,
): ParseInputResult {
  const level = openLevelOf(state, path);
  return level ? checkedAs({ kind: "refetchWhenShown", level }) : refuse("noSuchLevel");
}

/**
 * A level that is not open can be opened when the level above has its row. The
 * level above must be open itself: until its rows have come, nothing says that
 * the row is there.
 */
function parseRefetchImmediate(state: DraftGridState, path: LevelPath): ParseInputResult {
  if (!OpenLevels.isOpen(state.openLevels, path)) {
    const masterRowId = RowId.masterOf(path);
    if (
      masterRowId === null ||
      !OpenLevels.hasChildLevel(state.openLevels, RowId.levelPath(masterRowId), LevelPath.levelName(path))
    )
      return refuse("noSuchLevel");
    const row = expandableRowOf(state, masterRowId, "details");
    if (typeof row === "string") return refuse(row);
  }
  return checkedAs({ kind: "refetchImmediate", level: { path, [openableLevel]: true } });
}

function parseSetQuery(state: DraftGridState, command: Extract<GridCommand, { do: "setQuery" }>): ParseInputResult {
  const level = openLevelOf(state, command.path);
  if (!level) return refuse("noSuchLevel");
  if (isQueryOrPageUnchanged(state.openLevels, command)) return UNCHANGED;
  return checkedAs({ kind: "setQuery", level, query: command.query });
}

function parseSetPage(state: DraftGridState, command: Extract<GridCommand, { do: "setPage" }>): ParseInputResult {
  const { path, page } = command;
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  if (!Number.isInteger(page.number) || page.number < 1) return refuse("noSuchPage");
  if (isQueryOrPageUnchanged(state.openLevels, command)) return UNCHANGED;
  return checkedAs({ kind: "setPage", level, page });
}

/** In a grid that mounts every row a report is wrong whatever it names, so that is said first. */
function parseSetMountedRows(
  state: DraftGridState,
  { path, rows }: Extract<GridCommand, { do: "setMountedRows" }>,
): ParseInputResult {
  if (OpenLevels.isEveryRowMounted(state.openLevels)) return refuse("mountsAllRows");
  const level = openLevelOf(state, path);
  return level ? checkedAs({ kind: "setMountedRows", level, rows }) : refuse("noSuchLevel");
}

function parseSetDetailsExpanded(
  state: DraftGridState,
  { rowId, isExpanded }: Extract<GridCommand, { do: "setDetailsExpanded" }>,
): ParseInputResult {
  const row = expandableRowOf(state, rowId, "details");
  return typeof row === "string" ? refuse(row) : checkedAs({ kind: "setDetailsExpanded", row, isExpanded });
}

function parseSetRowExpanded(
  state: DraftGridState,
  { rowId, isExpanded }: Extract<GridCommand, { do: "setRowExpanded" }>,
): ParseInputResult {
  const row = expandableRowOf(state, rowId, "rows");
  return typeof row === "string" ? refuse(row) : checkedAs({ kind: "setRowExpanded", row, isExpanded });
}

function parseSetAllDetailsExpanded(
  state: DraftGridState,
  { path, areExpanded }: Extract<GridCommand, { do: "setAllDetailsExpanded" }>,
): ParseInputResult {
  if (path === null) return checkedAs({ kind: "setAllDetailsExpanded", level: null, areExpanded });
  const level = openLevelOf(state, path);
  return level ? checkedAs({ kind: "setAllDetailsExpanded", level, areExpanded }) : refuse("noSuchLevel");
}

function parseSetAllRowsExpanded(
  state: DraftGridState,
  { path, areExpanded }: Extract<GridCommand, { do: "setAllRowsExpanded" }>,
): ParseInputResult {
  if (path === null) return checkedAs({ kind: "setAllRowsExpanded", level: null, areExpanded });
  const level = openLevelOf(state, path);
  return level ? checkedAs({ kind: "setAllRowsExpanded", level, areExpanded }) : refuse("noSuchLevel");
}

/** Whether a cell can be written follows from its level, its row's kind and its column. That the column has an editor is asked of the user's edits alone. */
function parseWriteCells(
  state: DraftGridState,
  { path, cells }: Extract<GridCommand, { do: "writeCells" }>,
): ParseInputResult {
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  if (!state.writableLevelNames.includes(LevelPath.levelName(path))) return refuse("notWritable");
  const rows = listedRowsOf(state, level);
  const colIds = new Set(OpenLevels.columnsOf(state.openLevels, path).map(({ id }) => id));
  const writable: WritableCell[] = [];
  for (const { rowKey, colId, value } of cells) {
    const row = ListedRows.byKey(rows, rowKey);
    if (!row) return refuse("noSuchRow");
    if (!colIds.has(colId)) return refuse("noSuchColumn");
    if (capabilitiesFor(row.kind).editing === "none") return refuse("notWritable");
    if (ListedRows.isRowBeingSaved(rows, row.id)) return refuse("rowBeingSaved");
    writable.push({ rowKey, colId, value, rowValues: row.values, [writableCell]: true });
  }
  return checkedAs({ kind: "writeCells", level, cells: writable });
}

/** A level that takes new rows is one that lists an entry row, which it does not on a page that is not the last. */
function parseAddDraft(
  state: DraftGridState,
  { path, values = {} }: Extract<GridCommand, { do: "addDraft" }>,
): ParseInputResult {
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  if (ListedRows.entryRowKey(listedRowsOf(state, level)) === null) return refuse("notWritable");
  return checkedAs({ kind: "addDraft", level: { ...level, [draftableLevel]: true }, values });
}

function parseSubmitDraft(
  state: DraftGridState,
  { path, rowKey }: Extract<GridCommand, { do: "submitDraft" }>,
): ParseInputResult {
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  const rows = listedRowsOf(state, level);
  const row = ListedRows.byKey(rows, rowKey);
  if (!row) return refuse("noSuchRow");
  if (row.kind !== "draft" || ListedRows.isEntryRow(rows, row.id)) return refuse("notADraft");
  if (ListedRows.isRowBeingSaved(rows, row.id)) return refuse("rowBeingSaved");
  return checkedAs({ kind: "submitDraft", draft: { path, rowKey, [submittableDraft]: true } });
}

function parseRemoveRows(
  state: DraftGridState,
  { path, rowKeys }: Extract<GridCommand, { do: "removeRows" }>,
): ParseInputResult {
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  if (!state.writableLevelNames.includes(LevelPath.levelName(path))) return refuse("notWritable");
  const rows = listedRowsOf(state, level);
  const removable: RemovableRow[] = [];
  for (const rowKey of new Set(rowKeys)) {
    const row = ListedRows.byKey(rows, rowKey);
    if (!row) return refuse("noSuchRow");
    if (!ListedRows.isSelectable(rows, row)) return refuse("notWritable");
    if (ListedRows.isRowBeingSaved(rows, row.id)) return refuse("rowBeingSaved");
    removable.push({ rowKey, rowValues: row.values, [removableRow]: true });
  }
  return checkedAs({ kind: "removeRows", level, rows: removable });
}

function parseSetRowsSelected(
  state: DraftGridState,
  { rowIds, areSelected }: Extract<GridCommand, { do: "setRowsSelected" }>,
): ParseInputResult {
  for (const rowId of rowIds) {
    const refusal = refusalToSelect(state, rowId);
    if (refusal) return refuse(refusal);
  }
  if (!areSelected) return checkedAs({ kind: "setRowsSelected", rowIds, areSelected });
  if (state.rowSelection === "single" && new Set(rowIds).size > 1) return refuse("selectsOneRow");
  return checkedAs(selectRowsInputOf(state, rowIds));
}

/** Why the row `rowId` cannot be selected or deselected, or undefined when it can. */
function refusalToSelect(state: DraftGridState, rowId: RowId): GridRefusal["why"] | undefined {
  const level = openLevelOf(state, RowId.levelPath(rowId));
  if (!level) return "noSuchLevel";
  const row = levelRowOf(state, level, rowId);
  if (!row) return "noSuchRow";
  if (!isLevelShown(state, level.path)) return "levelHidden";
  const rows = listedRowsOf(state, level);
  if (ListedRows.isHidden(rows, rowId)) return "rowHidden";
  const isSelectable = OpenLevels.areRowsSelectable(state.openLevels, level.path) && ListedRows.isSelectable(rows, row);
  return isSelectable ? undefined : "notSelectable";
}

function parsePressRow(
  state: DraftGridState,
  { rowId, hasShift }: Extract<GridCommand, { do: "pressRow" }>,
): ParseInputResult {
  const to = cursorDestinationOf(state, rowId, null);
  if (typeof to === "string") return refuse(to);
  return checkedAs(
    ...(hasShift ? selectRunInputsOf(state, to, PRESS_PLACEMENT) : selectRowAloneInputsOf(state, to, PRESS_PLACEMENT)),
  );
}

function parseToggleRowSelected(
  state: DraftGridState,
  { rowId, hasShift }: Extract<GridCommand, { do: "toggleRowSelected" }>,
): ParseInputResult {
  const refusal = refusalToSelect(state, rowId);
  if (refusal) return refuse(refusal);
  const cursorTo = state.interactionMode === "row" ? cursorDestinationOf(state, rowId, null) : null;
  const moving: readonly CheckedInput[] =
    cursorTo === null || typeof cursorTo === "string"
      ? []
      : [{ kind: "moveCursor", to: cursorTo, placement: PRESS_PLACEMENT }];
  const isRun = hasShift && state.rowSelection === "multiple";
  const start = isRun ? rowSelectionStartIn(state, RowId.levelPath(rowId)) : null;
  if (start === null && SelectedRows.isSelected(state.selectedRows, rowId))
    return checkedAs(...moving, { kind: "setRowsSelected", rowIds: [rowId], areSelected: false });
  return checkedAs(...moving, selectRowsInputOf(state, selectableRowIdsFrom(state, start ?? rowId, rowId)), {
    kind: "setRowSelectionStart",
    rowId,
  });
}

function parseSetAllRowsSelected(
  state: DraftGridState,
  { path, areSelected }: Extract<GridCommand, { do: "setAllRowsSelected" }>,
): ParseInputResult {
  if (areSelected && state.rowSelection === "single") return refuse("selectsOneRow");
  if (path === null)
    return checkedAs({ kind: "setRowsSelected", rowIds: SelectedRows.everyRowId(state.selectedRows), areSelected });
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  if (!isLevelShown(state, path)) return refuse("levelHidden");
  const rowIds = selectableRowIdsBetween(state, path, 0, ListedRows.count(listedRowsOf(state, level)));
  return checkedAs({ kind: "setRowsSelected", rowIds, areSelected });
}

function parseActivateRow(
  state: DraftGridState,
  { rowId }: Extract<GridCommand, { do: "activateRow" }>,
): ParseInputResult {
  const row = activatableRowOf(state, rowId);
  return typeof row === "string" ? refuse(row) : checkedAs({ kind: "activateRow", row, path: RowId.levelPath(rowId) });
}

function parseRetryWrite(
  state: DraftGridState,
  { path, writeId }: Extract<GridCommand, { do: "retryWrite" }>,
): ParseInputResult {
  switch (DataSync.writeAt(state.sync, path, writeId)?.state.status) {
    case undefined:
      return refuse("noSuchWrite");
    case "refused":
    case "unclear":
      return checkedAs({ kind: "retryWrite", write: { path, writeId, [retryableWrite]: true } });
    case "draft":
    case "queued":
    case "sent":
      return refuse("writeNotFailed");
  }
}

function parseCancelWrite(
  state: DraftGridState,
  { path, writeId }: Extract<GridCommand, { do: "cancelWrite" }>,
): ParseInputResult {
  const write = DataSync.writeAt(state.sync, path, writeId);
  if (!write) return refuse("noSuchWrite");
  if (write.state.status === "sent") return refuse("writeSent");
  return checkedAs({ kind: "cancelWrite", write: { path, writeId, [cancellableWrite]: true } });
}

/** The row `rowId`, whose detail levels, or the rows under it, can be shown or hidden, or why they cannot. */
function expandableRowOf<Expands extends "details" | "rows">(
  state: DraftGridState,
  rowId: RowId,
  expands: Expands,
): ExpandableRow<Expands> | GridRefusal["why"] {
  const level = openLevelOf(state, RowId.levelPath(rowId));
  if (!level) return "noSuchLevel";
  const row = levelRowOf(state, level, rowId);
  if (!row) return "noSuchRow";
  const loaded: LoadedRow = { rowId, [loadedRow]: true };
  const canExpand =
    expands === "rows"
      ? ListedRows.canExpandRow(listedRowsOf(state, level), rowId)
      : OpenLevels.canExpandDetails(state.openLevels, level.path, row);
  return canExpand ? { ...loaded, expands, [expandableRow]: true } : "notExpandable";
}

/** The row `rowId`, which can be opened, or why it cannot. */
function activatableRowOf(state: DraftGridState, rowId: RowId): LevelRow | GridRefusal["why"] {
  const level = openLevelOf(state, RowId.levelPath(rowId));
  if (!level) return "noSuchLevel";
  const row = levelRowOf(state, level, rowId);
  if (!row) return "noSuchRow";
  return canActivateRow(capabilitiesFor(row.kind)) ? row : "notActivatable";
}

/** The row `rowId`, or its cell in `askedColId`, as a place the cursor can be put, or why it cannot. In a grid of `interactionMode: "row"` it is always the row. */
function cursorDestinationOf(
  state: DraftGridState,
  rowId: RowId,
  askedColId: ColId | null,
): CursorDestination | GridRefusal["why"] {
  const colId = state.interactionMode === "row" ? null : askedColId;
  const level = openLevelOf(state, RowId.levelPath(rowId));
  if (!level) return "noSuchLevel";
  const row = levelRowOf(state, level, rowId);
  if (!row) return "noSuchRow";
  if (!isLevelShown(state, level.path)) return "levelHidden";
  if (ListedRows.isHidden(listedRowsOf(state, level), rowId)) return "rowHidden";
  if (!canHoldCursor(row.kind, colId === null ? "row" : "cell")) return "cannotHoldCursor";
  if (colId !== null && !columnOf(state, rowId, colId)) return "noSuchColumn";
  return { rowId, [loadedRow]: true, colId, [cursorDestination]: true };
}

/** The place `location` names, or undefined for nowhere. */
function destinationAt(state: DraftGridState, location: CursorLocation): CursorDestination | undefined {
  if (location.at === "none") return undefined;
  const destination = cursorDestinationOf(state, location.rowId, location.at === "cell" ? location.colId : null);
  return typeof destination === "string" ? undefined : destination;
}

/** The cell at `destination`, if it is one and the user can edit it. */
function editableCellOf(state: DraftGridState, destination: CursorDestination): EditableCell | undefined {
  const { rowId, colId } = destination;
  if (colId === null) return undefined;
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, rowId);
  const column = columnOf(state, rowId, colId);
  const canWriteLevel = state.writableLevelNames.includes(LevelPath.levelName(path));
  if (!row || !column || !isCellEditable(row, column, canWriteLevel, ListedRows.isRowBeingSaved(rows, rowId)))
    return undefined;
  return { ...destination, colId, value: row.values[colId], [editableCell]: true };
}

/** Whether an edit is open. Here that is one the input leaves alone: see the top of this file. */
function isEditOpen(state: DraftGridState): boolean {
  return Cursor.editOf(state.cursor) !== null;
}

/** The column `colId` of the level of the row `rowId`, or undefined when it has none. */
function columnOf(state: DraftGridState, rowId: RowId, colId: ColId): ColumnStructure | undefined {
  return OpenLevels.columnOf(state.openLevels, RowId.levelPath(rowId), colId);
}

/** The row `rowId` that `level` has, listed or hidden, or undefined. */
function levelRowOf(state: DraftGridState, level: OpenLevel, rowId: RowId): LevelRow | undefined {
  return ListedRows.byId(listedRowsOf(state, level), rowId);
}

/** The listed rows of `level`, which an open level always has. */
function listedRowsOf(state: DraftGridState, level: OpenLevel): ListedRows {
  return state.rowsByLevel.get(level.path)!;
}

function openLevelOf(state: DraftGridState, path: LevelPath): OpenLevel | undefined {
  return OpenLevels.isOpen(state.openLevels, path) ? { path, [openLevel]: true } : undefined;
}

function checkedAs(...inputs: readonly CheckedInput[]): ParseInputResult {
  return { ok: true, inputs };
}

function refuse(why: GridRefusal["why"]): ParseInputResult {
  return { ok: false, refusal: { why } };
}
