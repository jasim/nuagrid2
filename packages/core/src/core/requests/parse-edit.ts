// Stage 1 of `transition`, run before `parseInput`: decides whether an
// incoming `GridInput` is a late effect result, is refused upfront, or is
// timely with an `EditEnd` directive (`"keep"`, `"cancel"`, or `"commit"`).
//
// `transition` applies the returned `EditEnd` on a speculative `GridDraft` and
// then runs `parseInput` against that post-edit state. If `parseInput` refuses
// the command, `transition` discards the draft so the open edit remains intact.
//
// When the open edit's last report is `"unparsed"`, any command that would
// commit it is refused with `editUnparsed` so the user's text stays in the
// editor. Only an explicit cancel or a row removal/collapse (`GridDraft.setRows`,
// `setDetailsExpansion`, `setRowExpansion`) ends an unparsed edit.

import { Cursor, type CursorLocation } from "../cursor";
import { DataSync, type Write } from "../data-sync";
import { effectFor, type EffectResult, type GridEffect } from "../effects";
import { OpenLevels } from "../open-levels";
import { queryEquals, RowId, type LevelPath, type RowKey } from "../shared";
import type { GridInput, GridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";
import { meaningsOfKey, type KeyMeaning } from "./key-map";

// ============================================================================
// Types
// ============================================================================

/** Directive telling `GridDraft.endEdit` how to handle any currently open cell edit. */
export type EditEnd =
  | { readonly kind: "keep" }
  | { readonly kind: "cancel" }
  /**
   * Write `value` (or the editor's last reported value when `value` is `undefined`), if it differs from
   * `edit.startValue`. A `value` says that the editor itself saved, and then the other cells of a range of one column
   * get it too.
   */
  | { readonly kind: "commit"; readonly value: unknown };

/** A live command or an effect result paired with its active `GridEffect`. */
export type TimelyInput =
  | Extract<GridInput, { kind: "command" }>
  | { readonly kind: "result"; readonly effect: GridEffect; readonly result: EffectResult };

/**
 * Outcome of `parseEdit`:
 * - `"timely"`: apply `end` to the draft, then validate `input` via `parseInput`.
 * - `"refused"`: the grid is `"disposed"`, the command references a `staleEdit`,
 *   or the command would commit an edit whose last report is `"unparsed"`.
 * - `"late"`: an effect result whose `ticket` is no longer in `state.effects`.
 */
export type ParseEditResult =
  | { readonly kind: "timely"; readonly end: EditEnd; readonly input: TimelyInput }
  | { readonly kind: "refused"; readonly refusal: GridRefusal }
  | { readonly kind: "late" };

// ============================================================================
// Reads
// ============================================================================

/** Classifies `input` against `state` and decides how it affects any open cell edit. */
export function parseEdit(state: GridState, input: GridInput): ParseEditResult {
  if (input.kind === "result") {
    // Ignore results whose ticket disappeared from `state.effects` (level closed, fetch replaced, or grid disposed).
    const effect = effectFor(state.effects, input.ticket);
    return effect
      ? { kind: "timely", end: KEEP, input: { kind: "result", effect, result: input.result } }
      : { kind: "late" };
  }
  if (state.life === "disposed") return { kind: "refused", refusal: { why: "disposed" } };

  const end = endByCommand(state, input.command);
  if (end === "staleEdit") return { kind: "refused", refusal: { why: "staleEdit" } };
  if (end.kind === "commit" && Cursor.editOf(state.cursor)?.reported.kind === "unparsed")
    return { kind: "refused", refusal: { why: "editUnparsed" } };
  return { kind: "timely", end, input };
}

/**
 * Returns `true` when the level at `command.path`, which must be open, asks its
 * data source for the query or the page of `command` already. Such a command
 * fetches nothing and leaves an open edit alone.
 */
export function isQueryOrPageUnchanged(
  openLevels: OpenLevels,
  command: Extract<GridCommand, { do: "setQuery" | "setPage" }>,
): boolean {
  return command.do === "setQuery"
    ? queryEquals(OpenLevels.queryOf(openLevels, command.path), command.query)
    : OpenLevels.pageOf(openLevels, command.path).number === command.page.number;
}

// ============================================================================
// Internal
// ============================================================================

const KEEP: EditEnd = { kind: "keep" };
const CANCEL: EditEnd = { kind: "cancel" };
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * Maps each command to its `EditEnd` directive, or `"staleEdit"` if an edit
 * command names an `editId` that is not currently open. When no edit is open,
 * `GridDraft.endEdit` ignores `"keep"`, `"cancel"`, and `"commit"`. An edit
 * kept here can still end later during `perform` if the command hides or
 * removes its cell.
 *
 * Rows being saved are read-only, so submitting the edited draft row commits
 * its open edit first, while removing the edited row cancels its open edit.
 *
 * Opening a row commits an edit in any row, because the host may leave the page.
 *
 * A new query or page commits an edit in its own level, whose rows it replaces.
 * The same query or page replaces none, so the edit stays open.
 */
function endByCommand({ cursor, sync, openLevels }: GridState, command: GridCommand): EditEnd | "staleEdit" {
  const edit = Cursor.editOf(cursor);
  const location = Cursor.locationOf(cursor);
  const ifOpen = (editId: number, end: EditEnd) => (editId === edit?.opened.editId ? end : "staleEdit");
  const commitUnlessOn = (to: CursorLocation) => (Cursor.locationEquals(location, to) ? KEEP : COMMIT);
  switch (command.do) {
    case "commitEdit":
      return ifOpen(command.editId, { kind: "commit", value: command.value });
    case "cancelEdit":
      return ifOpen(command.editId, CANCEL);
    case "reportEditValue":
      return ifOpen(command.editId, KEEP);
    case "dispose":
      return CANCEL;
    case "activateRow":
    case "focusRow":
    case "pressRow":
      return COMMIT;
    case "press":
    case "extendRange":
      return commitUnlessOn({ at: "cell", rowId: command.rowId, colId: command.colId });
    case "moveCursor":
      return command.to?.colId === undefined
        ? COMMIT
        : commitUnlessOn({ at: "cell", rowId: command.to.rowId, colId: command.to.colId });
    case "openEdit":
      return command.at ? commitUnlessOn({ at: "cell", ...command.at }) : KEEP;
    case "pressKey":
      return isMoveOfCursor(meaningsOfKey(command, location.at)[0]) ? COMMIT : KEEP;
    case "setQuery":
    case "setPage":
      return isInLevel(location, command.path) && !isQueryOrPageUnchanged(openLevels, command) ? COMMIT : KEEP;
    case "submitDraft":
      return isOnRow(location, command.path, command.rowKey) ? COMMIT : KEEP;
    case "removeRows":
      return command.rowKeys.some((rowKey) => isOnRow(location, command.path, rowKey)) ? CANCEL : KEEP;
    case "retryWrite":
    case "cancelWrite":
      return endByWriteCommand(location, DataSync.writeAt(sync, command.path, command.writeId), command.do);
    case "cancelFocusRow":
    case "addDraft":
    case "setDetailsExpanded":
    case "setAllDetailsExpanded":
    case "setRowExpanded":
    case "setAllRowsExpanded":
    case "refetchWhenShown":
    case "refetchImmediate":
    case "setMountedRows":
    case "writeCells":
    case "setRowsSelected":
    case "setAllRowsSelected":
    case "toggleRowSelected":
      return KEEP;
  }
}

function isMoveOfCursor(meaning: KeyMeaning | undefined): boolean {
  return meaning?.kind === "moveCursor" || meaning?.kind === "extendRange" || meaning?.kind === "moveCursorAndOpenEdit";
}

function isInLevel(location: CursorLocation, path: LevelPath): boolean {
  return location.at !== "none" && RowId.levelPath(location.rowId) === path;
}

function isOnRow(location: CursorLocation, path: LevelPath, rowKey: RowKey): boolean {
  return location.at !== "none" && location.rowId === RowId.createForEntity(path, rowKey);
}

/** Decides how `retryWrite` or `cancelWrite` affects an open edit on `write`'s row: retrying an insert commits it, cancelling an insert or retrying a remove cancels it, and cell writes keep it open. */
function endByWriteCommand(
  location: CursorLocation,
  write: Write | undefined,
  action: "retryWrite" | "cancelWrite",
): EditEnd {
  if (!write || !isOnRow(location, write.path, write.operation.rowKey)) return KEEP;
  switch (write.kind) {
    case "set":
      return KEEP;
    case "insert":
      return action === "retryWrite" ? COMMIT : CANCEL;
    case "remove":
      return action === "retryWrite" ? CANCEL : KEEP;
  }
}
