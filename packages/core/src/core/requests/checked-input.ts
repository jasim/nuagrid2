// The first stage of `transition`: an input is checked against the state, and
// becomes a checked input that holds references to what it acts on, or a
// refusal. It changes nothing.
//
// A reference is made from an id, here and nowhere else: each kind carries a
// mark of its own that is not exported, so no other code can write one, nor
// turn one kind into another. Holding one means the thing is in the state and
// can do what the reference's type says, so what performs a checked input
// needs no check of its own and cannot refuse. The references form a ladder,
// each adding one fact: a level that exists, a row it lists, a row that can
// expand its details, or a row of a shown level that can hold the cursor. An
// `OpenableLevel` stands beside it: one that exists, or is under a row that can
// expand its details and so can be opened. So does a `WritableCell`, which names
// its row by key, as a write does. A write is named by its level and id, and
// outlives both its row and its level: a `RetryableWrite` has failed, and a
// `CancellableWrite` is not with the data source.
//
// A listed row may be in a hidden level: a row can be expanded or collapsed
// while a row above it is collapsed. The cursor cannot be put there, so
// `CursorDestination` adds that its level is shown.

import { Cursor, type Placement } from "../cursor";
import { DataSync } from "../data-sync";
import { effectFor, type EffectResult, type GridEffect } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import {
  canHoldCursor,
  capabilitiesFor,
  Expansion,
  LevelPath,
  RowId,
  rowKindOf,
  type ColId,
  type NavigationDirection,
  type RowKey,
  type RowNode,
} from "../shared";
import type { GridInput, GridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";
import { meaningOfKey, type KeyCommand } from "./key-map";

// ============================================================================
// Types
// ============================================================================

/** What an input asks for, with what it acts on already checked. */
export type CheckedInput =
  | { readonly kind: "setDetailsExpanded"; readonly row: ExpandableRow; readonly isExpanded: boolean }
  /** `level` null: every level. */
  | { readonly kind: "setAllDetailsExpanded"; readonly level: OpenLevel | null; readonly areExpanded: boolean }
  | { readonly kind: "refetchWhenShown"; readonly level: OpenLevel }
  | { readonly kind: "refetchImmediate"; readonly level: OpenableLevel }
  /** The cells are of rows of `level`. */
  | { readonly kind: "writeCells"; readonly level: OpenLevel; readonly cells: readonly WritableCell[] }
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
  /** The result of an effect the state still asks for. */
  | { readonly kind: "result"; readonly effect: GridEffect; readonly result: EffectResult };

/**
 * Result of validating an input in `parseInput`.
 * - `"checked"`: zero or more validated inputs to execute (an unbound key
 *   produces an empty array; a list is used so a single key can expand into
 *   multiple inputs in the future). `isConsumed` is set only for `"pressKey"` commands
 *   and indicates whether the grid handled the key.
 * - `"refused"`: the command is invalid in the current state.
 * - `"late"`: an effect result whose ticket is no longer active in `state.effects`.
 */
export type ParsedInput =
  | { readonly kind: "checked"; readonly inputs: readonly CheckedInput[]; readonly isConsumed?: boolean }
  | { readonly kind: "refused"; readonly refusal: GridRefusal }
  | { readonly kind: "late" };

/** A level that is open. */
export type OpenLevel = { readonly path: LevelPath; readonly [openLevel]: true };

/** A level that is open, or that the schema declares under a listed row that can expand its details. */
export type OpenableLevel = { readonly path: LevelPath; readonly [openableLevel]: true };

/** A row its level lists, which is open. The row's id says which level that is. */
type ListedRow = { readonly rowId: RowId; readonly [listedRow]: true };

/** A listed row whose detail levels can be shown or hidden. */
export type ExpandableRow = ListedRow & { readonly expands: "details"; readonly [expandableRow]: true };

/**
 * Where a move puts the cursor: a listed row of a shown level that can hold
 * it, on its cell in `colId`, a column of its level, or on the whole row with
 * null.
 */
export type CursorDestination = ListedRow & { readonly colId: ColId | null; readonly [cursorDestination]: true };

/** A cell of a listed row that the data source can save, in a column of its level, with the value to write. `rowValues` is the row's values as last listed. */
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

/** `input` checked against `state`, or why it is refused or late. */
export function parseInput(state: GridState, input: GridInput): ParsedInput {
  if (input.kind === "result") {
    // An effect the state no longer asks for has nothing to say: its level has
    // closed, another fetch took its place, or the grid has ended.
    const effect = effectFor(state.effects, input.ticket);
    return effect ? checkedAs({ kind: "result", effect, result: input.result }) : LATE;
  }
  if (state.life === "disposed") return refuse("disposed");

  const { command } = input;
  switch (command.do) {
    case "dispose":
      return checkedAs({ kind: "dispose" });
    case "refetchWhenShown": {
      const level = openLevelOf(state, command.path);
      return level ? checkedAs({ kind: "refetchWhenShown", level }) : refuse("noSuchLevel");
    }
    case "refetchImmediate":
      return parseRefetchImmediate(state, command.path);
    case "setDetailsExpanded":
      return parseSetDetailsExpanded(state, command);
    case "writeCells":
      return parseWriteCells(state, command);
    case "retryWrite":
      return parseRetryWrite(state, command);
    case "cancelWrite":
      return parseCancelWrite(state, command);
    case "moveCursor": {
      const placement: Placement = { focus: command.focus ?? "take", scroll: command.scroll ?? "reveal" };
      if (command.to === null) return checkedAs({ kind: "moveCursor", to: null, placement });
      return parseCursorMove(state, command.to.rowId, command.to.colId ?? null, placement);
    }
    case "press":
      return parseCursorMove(state, command.rowId, command.colId, PRESS_PLACEMENT);
    case "pressKey":
      return parseKey(state, command);
    case "setAllDetailsExpanded":
      return parseSetAllDetailsExpanded(state, command);
  }
}

// ============================================================================
// Internal
// ============================================================================

// The mark of each kind of reference. None is exported.
const openLevel: unique symbol = Symbol("openLevel");
const openableLevel: unique symbol = Symbol("openableLevel");
const listedRow: unique symbol = Symbol("listedRow");
const expandableRow: unique symbol = Symbol("expandableRow");
const cursorDestination: unique symbol = Symbol("cursorDestination");
const writableCell: unique symbol = Symbol("writableCell");
const retryableWrite: unique symbol = Symbol("retryableWrite");
const cancellableWrite: unique symbol = Symbol("cancellableWrite");

/** A press takes focus, also when the cursor is there already, and scrolls nothing: the cell is under the pointer. */
const PRESS_PLACEMENT: Placement = { focus: "take", scroll: "keep" };

/** Keyboard moves focus the cursor's destination cell or row and scroll it into view. */
const KEY_PLACEMENT: Placement = { focus: "take", scroll: "reveal" };

const LATE: ParsedInput = { kind: "late" };
const KEY_NOT_CONSUMED: ParsedInput = { kind: "checked", inputs: [], isConsumed: false };

/**
 * Validates a `"pressKey"` command using the key map and current cursor location.
 * - Movement keys are always marked `isConsumed: true` (even if the cursor ends
 *   up staying in place) so the browser does not also scroll the page.
 * - Expansion keys are consumed only when the cursor's row can expand (and for
 *   a cell cursor, only when the cell's column has `hasDetailsExpansionControl`).
 */
function parseKey(state: GridState, command: KeyCommand): ParsedInput {
  const location = Cursor.locationOf(state.cursor);
  const meaning = meaningOfKey(command, location.at);
  if (meaning === undefined) return KEY_NOT_CONSUMED;
  if (meaning.kind === "moveCursor") {
    const { direction } = meaning;
    const input: CheckedInput = {
      kind: "moveCursorInDirection",
      direction,
      pageRowCount: command.pageRowCount,
      placement: KEY_PLACEMENT,
    };
    return { kind: "checked", inputs: [input], isConsumed: true };
  }
  if (location.at === "none") return KEY_NOT_CONSUMED;
  const { rowId } = location;
  if (location.at === "cell") {
    const column = OpenLevels.columnsOf(state.openLevels, RowId.levelPath(rowId)).find(
      ({ id }) => id === location.colId,
    );
    if (!column?.hasDetailsExpansionControl) return KEY_NOT_CONSUMED;
  }
  const isExpanded =
    meaning.kind === "toggleDetails" ? !Expansion.isExpanded(state.detailsExpansion, rowId) : meaning.isExpanded;
  const parsed = parseSetDetailsExpanded(state, { do: "setDetailsExpanded", rowId, isExpanded });
  return parsed.kind === "checked" ? { ...parsed, isConsumed: true } : KEY_NOT_CONSUMED;
}

/**
 * A level that is not open can be opened when the level above lists its row. The
 * level above must be open itself: until its rows have come, nothing says that
 * the row is there.
 */
function parseRefetchImmediate(state: GridState, path: LevelPath): ParsedInput {
  if (!OpenLevels.isOpen(state.openLevels, path)) {
    const masterRowId = RowId.masterOf(path);
    if (
      masterRowId === null ||
      !OpenLevels.hasChildLevel(state.openLevels, RowId.levelPath(masterRowId), LevelPath.levelName(path))
    )
      return refuse("noSuchLevel");
    const row = expandableRowOf(state, masterRowId);
    if (typeof row === "string") return refuse(row);
  }
  return checkedAs({ kind: "refetchImmediate", level: { path, [openableLevel]: true } });
}

function parseSetDetailsExpanded(
  state: GridState,
  { rowId, isExpanded }: Extract<GridCommand, { do: "setDetailsExpanded" }>,
): ParsedInput {
  const row = expandableRowOf(state, rowId);
  return typeof row === "string" ? refuse(row) : checkedAs({ kind: "setDetailsExpanded", row, isExpanded });
}

function parseSetAllDetailsExpanded(
  state: GridState,
  { path, areExpanded }: Extract<GridCommand, { do: "setAllDetailsExpanded" }>,
): ParsedInput {
  if (path === null) return checkedAs({ kind: "setAllDetailsExpanded", level: null, areExpanded });
  const level = openLevelOf(state, path);
  return level ? checkedAs({ kind: "setAllDetailsExpanded", level, areExpanded }) : refuse("noSuchLevel");
}

/** Whether a cell can be written follows from its level, its row's kind and its column. That the column has an editor is asked of the user's edits alone. */
function parseWriteCells(state: GridState, { path, cells }: Extract<GridCommand, { do: "writeCells" }>): ParsedInput {
  const level = openLevelOf(state, path);
  if (!level) return refuse("noSuchLevel");
  if (!state.writableLevelNames.includes(LevelPath.levelName(path))) return refuse("notWritable");
  const rows = state.rowsByLevel.get(path)!;
  const colIds = new Set(OpenLevels.columnsOf(state.openLevels, path).map(({ id }) => id));
  const writable: WritableCell[] = [];
  for (const { rowKey, colId, value } of cells) {
    const node = ListedRows.nodeByKey(rows, rowKey);
    if (!node) return refuse("noSuchRow");
    if (!colIds.has(colId)) return refuse("noSuchColumn");
    if (capabilitiesFor(rowKindOf(node)).editing !== "source") return refuse("notWritable");
    writable.push({ rowKey, colId, value, rowValues: node.values, [writableCell]: true });
  }
  return checkedAs({ kind: "writeCells", level, cells: writable });
}

function parseRetryWrite(state: GridState, { path, writeId }: Extract<GridCommand, { do: "retryWrite" }>): ParsedInput {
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
  state: GridState,
  { path, writeId }: Extract<GridCommand, { do: "cancelWrite" }>,
): ParsedInput {
  const write = DataSync.writeAt(state.sync, path, writeId);
  if (!write) return refuse("noSuchWrite");
  if (write.state.status === "sent") return refuse("writeSent");
  return checkedAs({ kind: "cancelWrite", write: { path, writeId, [cancellableWrite]: true } });
}

/** The row `rowId`, whose detail levels can be shown or hidden, or why they cannot. */
function expandableRowOf(state: GridState, rowId: RowId): ExpandableRow | GridRefusal["why"] {
  const level = openLevelOf(state, RowId.levelPath(rowId));
  if (!level) return "noSuchLevel";
  const node = listedNodeOf(state, level, rowId);
  if (!node) return "noSuchRow";
  const listed: ListedRow = { rowId, [listedRow]: true };
  if (!OpenLevels.canExpandDetails(state.openLevels, level.path, rowKindOf(node))) return "notExpandable";
  return { ...listed, expands: "details", [expandableRow]: true };
}

/** A move of the cursor to the row `rowId`, on its cell in `colId` or on the whole row with null, or why it is refused. */
function parseCursorMove(state: GridState, rowId: RowId, colId: ColId | null, placement: Placement): ParsedInput {
  const level = openLevelOf(state, RowId.levelPath(rowId));
  if (!level) return refuse("noSuchLevel");
  const node = listedNodeOf(state, level, rowId);
  if (!node) return refuse("noSuchRow");
  const isExpanded = (above: RowId) => Expansion.isExpanded(state.detailsExpansion, above);
  if (!OpenLevels.isShown(state.openLevels, level.path, { isExpanded })) return refuse("levelHidden");
  if (!canHoldCursor(rowKindOf(node), colId === null ? "row" : "cell")) return refuse("cannotHoldCursor");
  const hasColumn =
    colId === null || OpenLevels.columnsOf(state.openLevels, level.path).some((column) => column.id === colId);
  if (!hasColumn) return refuse("noSuchColumn");
  return checkedAs({
    kind: "moveCursor",
    to: { rowId, [listedRow]: true, colId, [cursorDestination]: true },
    placement,
  });
}

/** The node of the row `rowId` that `level` lists, or undefined. An open level always has its listed rows. */
function listedNodeOf(state: GridState, level: OpenLevel, rowId: RowId): RowNode | undefined {
  return ListedRows.nodeById(state.rowsByLevel.get(level.path)!, rowId);
}

function openLevelOf(state: GridState, path: LevelPath): OpenLevel | undefined {
  return OpenLevels.isOpen(state.openLevels, path) ? { path, [openLevel]: true } : undefined;
}

function checkedAs(input: CheckedInput): ParsedInput {
  return { kind: "checked", inputs: [input] };
}

function refuse(why: GridRefusal["why"]): ParsedInput {
  return { kind: "refused", refusal: { why } };
}
