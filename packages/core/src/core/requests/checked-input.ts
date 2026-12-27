// An input is checked against the state, once `parseEdit` has said what it does
// to the open edit and that is done. It becomes a checked input that holds
// references to what it acts on, or a refusal. It changes nothing.
//
// So an edit that is still open here is one the input leaves alone. A move or an
// opening that meets one names the edit's own cell, and does nothing.
//
// A reference is made from an id, here and nowhere else: each kind carries a
// mark of its own that is not exported, so no other code can write one, nor
// turn one kind into another. Holding one means the thing is in the state and
// can do what the reference's type says, so what performs a checked input
// needs no check of its own and cannot refuse. The references form a ladder,
// each adding one fact: a level that exists, a row it has loaded, a row that can
// expand its details or the rows under it, or a listed row of a shown level that
// can hold the cursor. An
// `OpenableLevel` stands beside it: one that exists, or is under a row that can
// expand its details and so can be opened. So does a `WritableCell`, which names
// its row by key, as a write does. A write is named by its level and id, and
// outlives both its row and its level: a `RetryableWrite` has failed, and a
// `CancellableWrite` is not with the data source. A `DraftableLevel` takes new
// rows, a `SubmittableDraft` is a new row to send, and a `RemovableRow` a row to
// remove. Neither of the two is being saved as a whole already.
//
// A loaded row may be in a hidden level, or be hidden by a collapsed row of its
// own: it can be written, expanded or collapsed all the same. The cursor cannot be
// put there, so `CursorDestination` adds that its level is shown and lists it, and
// `EditableCell` that the user can edit the cell there.

import { Cursor, type CursorLocation, type EditReport, type Placement } from "../cursor";
import { DataSync } from "../data-sync";
import type { EffectResult, GridEffect } from "../effects";
import { ListedRows } from "../listed-rows";
import { isLevelShown, wrappedCursorMove } from "../movement";
import { OpenLevels, type ColumnStructure } from "../open-levels";
import {
  canEditStartOn,
  canHoldCursor,
  capabilitiesFor,
  Expansion,
  isCellEditable,
  LevelPath,
  RowId,
  type CellEditorStart,
  type ColId,
  type CommitTarget,
  type DraftRow,
  type LevelRow,
  type NavigationDirection,
  type RowKey,
  type RowNode,
} from "../shared";
import type { DraftGridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";
import { meaningsOfKey, type KeyCommand, type KeyMeaning } from "./key-map";
import type { TimelyInput } from "./parse-edit";

// ============================================================================
// Types
// ============================================================================

/** What an input asks for, with what it acts on already checked. */
export type CheckedInput =
  | { readonly kind: "setDetailsExpanded"; readonly row: ExpandableRow<"details">; readonly isExpanded: boolean }
  /** `level` null: every level. */
  | { readonly kind: "setAllDetailsExpanded"; readonly level: OpenLevel | null; readonly areExpanded: boolean }
  | { readonly kind: "setRowExpanded"; readonly row: ExpandableRow<"rows">; readonly isExpanded: boolean }
  /** `level` null: every level. */
  | { readonly kind: "setAllRowsExpanded"; readonly level: OpenLevel | null; readonly areExpanded: boolean }
  | { readonly kind: "refetchWhenShown"; readonly level: OpenLevel }
  | { readonly kind: "refetchImmediate"; readonly level: OpenableLevel }
  /** The cells are of rows of `level`. */
  | { readonly kind: "writeCells"; readonly level: OpenLevel; readonly cells: readonly WritableCell[] }
  | { readonly kind: "addDraft"; readonly level: DraftableLevel; readonly values: DraftRow["values"] }
  | { readonly kind: "submitDraft"; readonly draft: SubmittableDraft }
  /** The rows are of `level`, each once. */
  | { readonly kind: "removeRows"; readonly level: OpenLevel; readonly rows: readonly RemovableRow[] }
  | { readonly kind: "retryWrite"; readonly write: RetryableWrite }
  | { readonly kind: "cancelWrite"; readonly write: CancellableWrite }
  | { readonly kind: "dispose" }
  /** `to` null: no cursor. A press is checked into this too, with its own placement. */
  | { readonly kind: "moveCursor"; readonly to: CursorDestination | null; readonly placement: Placement }
  /** Move the cursor in `direction` from its current location; `movement/` computes the destination during `perform`. */
  | {
      readonly kind: "moveCursorInDirection";
      readonly direction: NavigationDirection;
      readonly pageRowCount: number;
      readonly placement: Placement;
    }
  /** The cursor is on `cell`: a move to it, where one is needed, comes before. */
  | { readonly kind: "openEdit"; readonly cell: EditableCell; readonly start: CellEditorStart }
  /** An edit is open, and `report` is of it. */
  | { readonly kind: "reportEditValue"; readonly report: EditReport }
  /** The result of an effect the state still asks for. */
  | { readonly kind: "result"; readonly effect: GridEffect; readonly result: EffectResult };

/**
 * Result of validating an input in `parseInput`.
 * - `ok: true`: the validated inputs to execute, in order. There are none for an
 *   unbound key, or once the edit was ended and nothing is left to do, and more
 *   than one for a move that opens an editor. `isConsumed` is set only for `"pressKey"` commands
 *   and indicates whether the grid handled the key.
 * - `ok: false`: the command is invalid in the current state.
 */
export type ParseInputResult =
  | { readonly ok: true; readonly inputs: readonly CheckedInput[]; readonly isConsumed?: boolean }
  | { readonly ok: false; readonly refusal: GridRefusal };

/** A level that is open. */
export type OpenLevel = { readonly path: LevelPath; readonly [openLevel]: true };

/** A level that is open, or that the schema declares under a loaded row that can expand its details. */
export type OpenableLevel = { readonly path: LevelPath; readonly [openableLevel]: true };

/** A row that its level has, which is open, whether or not a collapsed row hides it. The row's id says which level that is. */
type LoadedRow = { readonly rowId: RowId; readonly [loadedRow]: true };

/** A loaded row whose detail levels can be shown or hidden, or that has rows under it that can be listed or hidden. */
export type ExpandableRow<Expands extends "details" | "rows"> = LoadedRow & {
  readonly expands: Expands;
  readonly [expandableRow]: true;
};

/**
 * Where a move puts the cursor: a listed row of a shown level that can hold
 * it, on its cell in `colId`, a column of its level, or on the whole row with
 * null.
 */
export type CursorDestination = LoadedRow & { readonly colId: ColId | null; readonly [cursorDestination]: true };

/** A cell the cursor can be on and the user can edit. `value` is what it shows. */
export type EditableCell = CursorDestination & {
  readonly colId: ColId;
  readonly value: unknown;
  readonly [editableCell]: true;
};

/** An open level that takes new rows. */
export type DraftableLevel = OpenLevel & { readonly [draftableLevel]: true };

/** A new row that is not being saved: it was not sent yet, or its save failed. */
export type SubmittableDraft = {
  readonly path: LevelPath;
  readonly rowKey: RowKey;
  readonly [submittableDraft]: true;
};

/** A loaded row that can be removed and is not being saved as a whole. `rowValues` is the row's values as last read. */
export type RemovableRow = {
  readonly rowKey: RowKey;
  readonly rowValues: RowNode["values"];
  readonly [removableRow]: true;
};

/** A cell of a loaded row that the data source can save, in a column of its level, with the value to write. `rowValues` is the row's values as last read. */
export type WritableCell = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  readonly rowValues: RowNode["values"];
  readonly [writableCell]: true;
};

/** A write that failed. */
export type RetryableWrite = { readonly path: LevelPath; readonly writeId: number; readonly [retryableWrite]: true };

/** A write that is not with the data source: it failed, or was not sent yet. */
export type CancellableWrite = {
  readonly path: LevelPath;
  readonly writeId: number;
  readonly [cancellableWrite]: true;
};

// ============================================================================
// Reads
// ============================================================================

/** `input` checked against `state`, in which the open edit was ended if `parseEdit` said so, or why it is refused. */
export function parseInput(state: DraftGridState, input: TimelyInput): ParseInputResult {
  return input.kind === "result" ? checkedAs(input) : parseCommand(state, input.command);
}

// ============================================================================
// Internal
// ============================================================================

function parseCommand(state: DraftGridState, command: GridCommand): ParseInputResult {
  switch (command.do) {
    case "dispose":
      return checkedAs({ kind: "dispose" });
    case "refetchWhenShown":
      return parseRefetchWhenShown(state, command);
    case "refetchImmediate":
      return parseRefetchImmediate(state, command.path);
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

/**
 * Validates a `"pressKey"` command using the key map and current cursor location.
 * Of the key's meanings, the first that the cursor's cell or row can do counts.
 * - Movement keys are always marked `isConsumed: true` (even if the cursor ends
 *   up staying in place) so the browser does not also scroll the page.
 * - Expansion keys are consumed only when the cursor's row can expand, and Enter
 *   and Space only where they work the control (`isAtExpansionControl`), but for
 *   Space on a cell, which is the control's there on every row.
 * - Keys that open an editor are consumed only when the cell can be edited and
 *   its column starts on them.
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
    case "moveCursor":
      return [{ kind: "moveCursorInDirection", direction: meaning.direction, pageRowCount, placement: KEY_PLACEMENT }];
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

/** Whether Enter and Space work the expansion control at `location`: anywhere on a row that is one control, as a heading is, and on any other row only on a cell of the column that draws the control. */
function isAtExpansionControl(state: DraftGridState, location: Exclude<CursorLocation, { at: "none" }>): boolean {
  const { rowId } = location;
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  const row = rows && ListedRows.byId(rows, rowId);
  if (row && capabilitiesFor(row.kind).expansion === "row") return true;
  return location.at === "cell" && (columnOf(state, rowId, location.colId)?.hasExpansionControl ?? false);
}

/** What the expansion control of the row `rowId` does: to the rows under it, or where it has none, to its detail levels. Undefined when it has neither. */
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

/** A level that takes new rows is one that offers an entry row: its key was given when the level opened. */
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
  if (row.kind !== "draft" || isEntryRow(rows, rowKey)) return refuse("notADraft");
  if (ListedRows.isRowBeingSaved(rows, row.id)) return refuse("rowBeingSaved");
  return checkedAs({ kind: "submitDraft", draft: { path, rowKey, [submittableDraft]: true } });
}

/** A row that row-level operations can target can be removed, except the entry row, which is no row yet. */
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
    if (!row.isSelectable || isEntryRow(rows, rowKey)) return refuse("notWritable");
    if (ListedRows.isRowBeingSaved(rows, row.id)) return refuse("rowBeingSaved");
    removable.push({ rowKey, rowValues: row.values, [removableRow]: true });
  }
  return checkedAs({ kind: "removeRows", level, rows: removable });
}

/** Whether `rowKey` is of the blank row in which nothing was written yet. */
function isEntryRow(rows: ListedRows, rowKey: RowKey): boolean {
  return ListedRows.entryRowKey(rows) === rowKey;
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
      : OpenLevels.canExpandDetails(state.openLevels, level.path, row.kind);
  return canExpand ? { ...loaded, expands, [expandableRow]: true } : "notExpandable";
}

/** The row `rowId`, or its cell in `colId`, as a place the cursor can be put, or why it cannot. */
function cursorDestinationOf(
  state: DraftGridState,
  rowId: RowId,
  colId: ColId | null,
): CursorDestination | GridRefusal["why"] {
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
  if (!row || !column || !isCellEditable(row.kind, column, canWriteLevel, ListedRows.isRowBeingSaved(rows, rowId)))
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
