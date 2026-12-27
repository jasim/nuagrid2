// The first half of `parseInput`'s work, done before it: what an input does to
// the edit that is open, read from one table. `transition` ends the edit as
// this says, and `parseInput` then checks the input against the state that
// leaves. When `parseInput` refuses it, the edit was never ended.
//
// An edit that holds text its column cannot parse is not saved, and what would
// save it is refused, so that the text stays in the editor. Only a cancel ends
// such an edit, or its cell being taken away (`GridDraft.setRows`,
// `GridDraft.setDetailsExpansion` and `GridDraft.setRowExpansion`).

import { Cursor, type CursorLocation } from "../cursor";
import { DataSync, type Write } from "../data-sync";
import { effectFor, type EffectResult, type GridEffect } from "../effects";
import { RowId, type LevelPath, type RowKey } from "../shared";
import type { GridInput, GridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";
import { meaningsOfKey, type KeyMeaning } from "./key-map";

/** How an open edit ends, or that it does not. */
export type EditEnd =
  | { readonly kind: "keep" }
  | { readonly kind: "cancel" }
  /** Write `value`, or with undefined what the editor last reported, if that differs from what the cell showed when the edit opened. */
  | { readonly kind: "commit"; readonly value: unknown };

/** A command, or a result with the effect that it answers. */
export type TimelyInput =
  | Extract<GridInput, { kind: "command" }>
  | { readonly kind: "result"; readonly effect: GridEffect; readonly result: EffectResult };

/**
 * What an input does to the open edit.
 * - `"timely"`: end the edit as `end` says, then check `input`.
 * - `"refused"`: the edit would be saved and cannot be, the command names an edit that is not open, or the grid has ended.
 * - `"late"`: a result whose ticket is no longer in `state.effects`.
 */
export type ParseEditResult =
  | { readonly kind: "timely"; readonly end: EditEnd; readonly input: TimelyInput }
  | { readonly kind: "refused"; readonly refusal: GridRefusal }
  | { readonly kind: "late" };

/** What `input` does to the edit open in `state`, or why it is refused or late. */
export function parseEdit(state: GridState, input: GridInput): ParseEditResult {
  if (input.kind === "result") {
    // An effect the state no longer asks for has nothing to say: its level has
    // closed, another fetch took its place, or the grid has ended.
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

const KEEP: EditEnd = { kind: "keep" };
const CANCEL: EditEnd = { kind: "cancel" };
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * The table: what each command does to the open edit, or "staleEdit" when the
 * command names another. An edit that is kept may still end, when the command
 * takes its cell away. With no edit open there is nothing to end, whatever this
 * says.
 *
 * A row that is being saved takes no edit, so what sends the edit's own row to be
 * saved as a new row commits the edit first, and what removes the row cancels it.
 */
function endByCommand({ cursor, sync }: GridState, command: GridCommand): EditEnd | "staleEdit" {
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
    case "press":
      return commitUnlessOn({ at: "cell", rowId: command.rowId, colId: command.colId });
    case "moveCursor":
      return command.to?.colId === undefined
        ? COMMIT
        : commitUnlessOn({ at: "cell", rowId: command.to.rowId, colId: command.to.colId });
    case "openEdit":
      return command.at ? commitUnlessOn({ at: "cell", ...command.at }) : KEEP;
    case "pressKey":
      return isMoveOfCursor(meaningsOfKey(command, location.at)[0]) ? COMMIT : KEEP;
    case "submitDraft":
      return isOnRow(location, command.path, command.rowKey) ? COMMIT : KEEP;
    case "removeRows":
      return command.rowKeys.some((rowKey) => isOnRow(location, command.path, rowKey)) ? CANCEL : KEEP;
    case "retryWrite":
    case "cancelWrite":
      return endByWriteCommand(location, DataSync.writeAt(sync, command.path, command.writeId), command.do);
    case "addDraft":
    case "setDetailsExpanded":
    case "setAllDetailsExpanded":
    case "setRowExpanded":
    case "setAllRowsExpanded":
    case "refetchWhenShown":
    case "refetchImmediate":
    case "writeCells":
      return KEEP;
  }
}

function isMoveOfCursor(meaning: KeyMeaning | undefined): boolean {
  return meaning?.kind === "moveCursor" || meaning?.kind === "moveCursorAndOpenEdit";
}

function isOnRow(location: CursorLocation, path: LevelPath, rowKey: RowKey): boolean {
  return location.at !== "none" && location.rowId === RowId.createForEntity(path, rowKey);
}

/** What a retry or a cancel of `write` does to the edit open at `location`. For the edit's own row, a retried insert or remove submits or removes it, and with a cancelled insert it goes. */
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
