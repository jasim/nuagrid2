// The keys that act on the cursor or its row, and what each means there: the
// one place that says it.
//
// It is a table, so a key that is not in it, or is pressed with other
// modifiers than it lists, means nothing to the cursor and is not consumed.
// Shift with a movement key, Shift+Space and Alt+Down are left out on purpose:
// they wait for selection and the column menu.
//
// Keys that concern only where DOM focus is, which the core does not know, are
// in the renderer's `routeKeyDown`: Escape, which takes focus from the cursor to
// the grid's outermost box, Tab on that box, which leaves the grid, and Enter and Space on a level's
// Retry button.
//
// A meaning is what the key asks for with the cursor where it is, not whether
// that can be done: `parseInput` asks the row and its column.

import type { CursorLocation } from "../cursor";
import type { NavigationDirection } from "../shared";
import type { GridCommand } from "./commands";

export type KeyCommand = Extract<GridCommand, { do: "key" }>;

export type KeyMeaning =
  | { readonly kind: "moveCursor"; readonly direction: NavigationDirection }
  /** Expand or collapse the cursor's row, by whichever it is not. For a cursor on the cell that draws the control. */
  | { readonly kind: "toggleDetails" }
  /** Expand or collapse the cursor's row. */
  | { readonly kind: "setDetailsExpanded"; readonly expanded: boolean };

/**
 * What `command`'s key means with the cursor at `at`, or undefined when it
 * means nothing. With no cursor, or pressed on the grid as a whole, only the
 * keys that move the cursor mean anything.
 */
export function meaningOfKey(command: KeyCommand, at: CursorLocation["at"]): KeyMeaning | undefined {
  const chord = `${command.ctrl || command.meta ? "Ctrl+" : ""}${command.alt ? "Alt+" : ""}${command.shift ? "Shift+" : ""}${command.key}`;
  const meaning = (at === "row" ? KEYS_ON_A_ROW : KEYS_ON_A_CELL).get(chord);
  const isOnCursor = at !== "none" && command.pressedOn === "cursor";
  return isOnCursor || meaning?.kind === "moveCursor" ? meaning : undefined;
}

const move = (direction: NavigationDirection): KeyMeaning => ({ kind: "moveCursor", direction });

/** By chord, as `meaningOfKey` writes it. "Ctrl+" is Ctrl or Cmd, and " " is Space. */
const KEYS_ON_BOTH: readonly (readonly [chord: string, meaning: KeyMeaning])[] = [
  ["ArrowDown", move("down")],
  ["ArrowUp", move("up")],
  ["Home", move("rowStart")],
  ["End", move("rowEnd")],
  ["PageDown", move("pageDown")],
  ["PageUp", move("pageUp")],
  ["Ctrl+Home", move("start")],
  ["Ctrl+ArrowUp", move("start")],
  ["Ctrl+End", move("end")],
  ["Ctrl+ArrowDown", move("end")],
];

const KEYS_ON_A_CELL: ReadonlyMap<string, KeyMeaning> = new Map([
  ...KEYS_ON_BOTH,
  ["ArrowRight", move("right")],
  ["ArrowLeft", move("left")],
  ["Tab", move("next")],
  ["Shift+Tab", move("prev")],
  [" ", { kind: "toggleDetails" }],
  ["Enter", { kind: "toggleDetails" }],
]);

/** A row has no next cell, so Tab goes on to the next row, as Down does. */
const KEYS_ON_A_ROW: ReadonlyMap<string, KeyMeaning> = new Map([
  ...KEYS_ON_BOTH,
  ["ArrowRight", { kind: "setDetailsExpanded", expanded: true }],
  ["ArrowLeft", { kind: "setDetailsExpanded", expanded: false }],
  ["Tab", move("down")],
  ["Shift+Tab", move("up")],
]);
