// The first half of `parseInput`'s work, done before it: what an input does to
// the edit that is open, read from one table. `transition` ends the edit as
// this says, and `parseInput` then checks the input against the state that
// leaves. When `parseInput` refuses it, the edit was never ended.
//
// An edit that holds text its column cannot parse is not saved, and what would
// save it is refused, so that the text stays in the editor. Only a cancel ends
// such an edit, or its cell being taken away (`GridDraft.setRows` and
// `GridDraft.setDetailsExpansion`).

import { Cursor, type CursorLocation, type Edit } from "../cursor";
import { effectFor, type EffectResult, type GridEffect } from "../effects";
import type { GridInput, GridState } from "../transition";
import type { GridCommand, GridRefusal } from "./commands";
import { meaningsOfKey } from "./key-map";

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
export type ParsedEdit =
  | { readonly kind: "timely"; readonly end: EditEnd; readonly input: TimelyInput }
  | { readonly kind: "refused"; readonly refusal: GridRefusal }
  | { readonly kind: "late" };

/** What `input` does to the edit open in `state`, or why it is refused or late. */
export function parseEdit(state: GridState, input: GridInput): ParsedEdit {
  if (input.kind === "result") {
    // An effect the state no longer asks for has nothing to say: its level has
    // closed, another fetch took its place, or the grid has ended.
    const effect = effectFor(state.effects, input.ticket);
    return effect
      ? { kind: "timely", end: KEEP, input: { kind: "result", effect, result: input.result } }
      : { kind: "late" };
  }
  if (state.life === "disposed") return { kind: "refused", refusal: { why: "disposed" } };

  const edit = Cursor.editOf(state.cursor);
  const end = endByCommand(edit, Cursor.locationOf(state.cursor), input.command);
  if (end === "staleEdit") return { kind: "refused", refusal: { why: "staleEdit" } };
  if (end.kind === "commit" && edit?.reported.kind === "unparsed")
    return { kind: "refused", refusal: { why: "editUnparsed" } };
  return { kind: "timely", end, input };
}

const KEEP: EditEnd = { kind: "keep" };
const CANCEL: EditEnd = { kind: "cancel" };
const COMMIT: EditEnd = { kind: "commit", value: undefined };

/**
 * The table: what each command does to `edit`, which is open on the cell at
 * `location`, or "staleEdit" when the command names another. An edit that is
 * kept may still end, when the command takes its cell away. With no edit open
 * there is nothing to end, whatever this says.
 */
function endByCommand(edit: Edit | null, location: CursorLocation, command: GridCommand): EditEnd | "staleEdit" {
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
    case "pressKey": {
      const [meaning] = meaningsOfKey(command, location.at);
      return meaning?.kind === "moveCursor" || meaning?.kind === "moveCursorAndOpenEdit" ? COMMIT : KEEP;
    }
    case "setDetailsExpanded":
    case "setAllDetailsExpanded":
    case "refetchWhenShown":
    case "refetchImmediate":
    case "writeCells":
    case "retryWrite":
    case "cancelWrite":
      return KEEP;
  }
}
