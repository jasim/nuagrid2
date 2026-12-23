// Authoritative key map for cursor navigation and row expansion.
//
// Keys are looked up in a fixed table by modifier chord, so any key not listed
// here (or pressed with extra modifiers) has no meaning and is not consumed.
// Shift + navigation keys, Shift+Space, and Alt+Down are intentionally omitted
// because they are reserved for selection and the column menu.
//
// Keys that depend only on DOM focus (which the core does not track) are
// handled in the renderer's `routeKeyDown`: Escape moves focus from the cursor
// to the grid's outer container, Tab on the outer container leaves the grid,
// and Enter or Space on a level's Retry button triggers a refetch.
//
// This module only maps a key press to the action it requests. `parseInput`
// checks whether the target row or column actually supports that action.

import type { CursorLocation } from "../cursor";
import type { NavigationDirection } from "../shared";
import type { GridCommand } from "./commands";

export type KeyCommand = Extract<GridCommand, { do: "pressKey" }>;

export type KeyMeaning =
  | { readonly kind: "moveCursor"; readonly direction: NavigationDirection }
  /** Toggle expansion of the cursor's row (used when the cursor is on a cell with an expansion control). */
  | { readonly kind: "toggleDetails" }
  /** Explicitly expand or collapse the cursor's row. */
  | { readonly kind: "setDetailsExpanded"; readonly isExpanded: boolean };

/**
 * Maps a `KeyCommand` to its `KeyMeaning` given the current cursor mode (`at`),
 * or returns `undefined` if the key is not bound. When there is no cursor or
 * the key was pressed on the outer grid container (`pressedOn: "grid"`), only
 * cursor-movement keys are active.
 */
export function meaningOfKey(command: KeyCommand, at: CursorLocation["at"]): KeyMeaning | undefined {
  const chord = `${command.hasControl || command.hasMeta ? "Ctrl+" : ""}${command.hasAlt ? "Alt+" : ""}${command.hasShift ? "Shift+" : ""}${command.key}`;
  const meaning = (at === "row" ? KEYS_ON_A_ROW : KEYS_ON_A_CELL).get(chord);
  const isOnCursor = at !== "none" && command.pressedOn === "cursor";
  return isOnCursor || meaning?.kind === "moveCursor" ? meaning : undefined;
}

const move = (direction: NavigationDirection): KeyMeaning => ({ kind: "moveCursor", direction });

/** Key bindings shared by cell and row cursors. `"Ctrl+"` matches Ctrl or Cmd, and `" "` is Space. */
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
  ["Shift+Tab", move("previous")],
  [" ", { kind: "toggleDetails" }],
  ["Enter", { kind: "toggleDetails" }],
]);

/** Key bindings for a whole-row cursor. Because a row cursor has no columns, Tab and Shift+Tab move to the next or previous row. */
const KEYS_ON_A_ROW: ReadonlyMap<string, KeyMeaning> = new Map([
  ...KEYS_ON_BOTH,
  ["ArrowRight", { kind: "setDetailsExpanded", isExpanded: true }],
  ["ArrowLeft", { kind: "setDetailsExpanded", isExpanded: false }],
  ["Tab", move("down")],
  ["Shift+Tab", move("up")],
]);
