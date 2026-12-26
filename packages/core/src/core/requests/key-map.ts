// Authoritative key map for cursor navigation, editing and row expansion.
//
// Keys are looked up in a fixed table by modifier chord, so any key not listed
// here (or pressed with extra modifiers) has no meaning and is not consumed.
// Shift + navigation keys and Alt+Down are intentionally omitted because they
// are reserved for selection and the column menu. The one form that is not in a
// table is any typed character, which starts an edit with that character.
//
// A key may mean more than one thing. Its meanings are in the order they are
// tried, and the first that the cursor's cell can do is what the key does.
//
// Keys that depend only on DOM focus (which the core does not track) are
// handled in the renderer's `routeKeyDown`: Escape moves focus from the cursor
// to the grid's outer container, Tab on the outer container leaves the grid,
// and Enter or Space on a level's Retry button triggers a refetch.
//
// In an open editor every key but Tab is the editor's own: it sends `commitEdit`
// for Enter and `cancelEdit` for Escape.
//
// This module only maps a key press to the actions it requests. `parseInput`
// checks whether the target row or column actually supports that action.

import type { CursorLocation } from "../cursor";
import type { CellEditorStart, NavigationDirection } from "../shared";
import type { GridCommand } from "./commands";

export type KeyCommand = Extract<GridCommand, { do: "pressKey" }>;

export type KeyMeaning =
  | { readonly kind: "moveCursor"; readonly direction: NavigationDirection }
  /** Save the open edit, move, and open the editor there: Tab in an editor. */
  | { readonly kind: "moveCursorAndOpenEdit"; readonly direction: NavigationDirection }
  /** Open the editor of the cursor's cell. */
  | { readonly kind: "openEdit"; readonly start: CellEditorStart }
  /** Expand or collapse, whichever it is not, what the expansion control of the cursor's row does: the rows under it, or its detail levels where it has none (used when the cursor is on a cell with that control, or on a row that is one control, as a heading is). */
  | { readonly kind: "toggleExpansion" }
  /** Explicitly expand or collapse the same. */
  | { readonly kind: "setExpanded"; readonly isExpanded: boolean }
  /** Take the key and do nothing, where `toggleExpansion` would work if the row had something to expand. */
  | { readonly kind: "doNothingAtExpansionControl" };

/**
 * Maps a `KeyCommand` to its `KeyMeaning`s given the current cursor mode (`at`),
 * in the order they are tried, or to none if the key is not bound. When there
 * is no cursor or the key was pressed on the outer grid container
 * (`pressedOn: "grid"`), only cursor-movement keys are active.
 */
export function meaningsOfKey(command: KeyCommand, at: CursorLocation["at"]): readonly KeyMeaning[] {
  const chord = `${command.hasControl || command.hasMeta ? "Ctrl+" : ""}${command.hasAlt ? "Alt+" : ""}${command.hasShift ? "Shift+" : ""}${command.key}`;
  if (command.pressedOn === "editor") return KEYS_IN_AN_EDITOR.get(chord) ?? NO_MEANING;
  const meanings = (at === "row" ? KEYS_ON_A_ROW : KEYS_ON_A_CELL).get(chord) ?? NO_MEANING;
  if (at === "none" || command.pressedOn === "grid") return meanings.filter(({ kind }) => kind === "moveCursor");
  return at === "cell" && isTypedCharacter(command)
    ? [...meanings, { kind: "openEdit", start: { kind: "type", typedSeed: command.key } }]
    : meanings;
}

/** Whether the key types one character. Named keys ("Enter", "F2") are longer. */
function isTypedCharacter({ key, hasControl, hasMeta, hasAlt }: KeyCommand): boolean {
  return [...key].length === 1 && !hasControl && !hasMeta && !hasAlt;
}

const NO_MEANING: readonly KeyMeaning[] = [];

type KeyBinding = readonly [chord: string, meanings: readonly KeyMeaning[]];
type KeyMap = ReadonlyMap<string, readonly KeyMeaning[]>;

const move = (direction: NavigationDirection): readonly KeyMeaning[] => [{ kind: "moveCursor", direction }];

/** Key bindings shared by cell and row cursors. `"Ctrl+"` matches Ctrl or Cmd, and `" "` is Space. */
const KEYS_ON_BOTH: readonly KeyBinding[] = [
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

const KEYS_ON_A_CELL: KeyMap = new Map<string, readonly KeyMeaning[]>([
  ...KEYS_ON_BOTH,
  ["ArrowRight", move("right")],
  ["ArrowLeft", move("left")],
  ["Tab", move("next")],
  ["Shift+Tab", move("previous")],
  // In the column with the expansion control Space is the control's on every row, also one with nothing to expand:
  // there it would otherwise open the editor of a name that the user only meant to pass. Elsewhere it is a typed character.
  [" ", [{ kind: "toggleExpansion" }, { kind: "doNothingAtExpansionControl" }]],
  ["Enter", [{ kind: "openEdit", start: { kind: "enter" } }, { kind: "toggleExpansion" }]],
]);

const KEYS_IN_AN_EDITOR: KeyMap = new Map<string, readonly KeyMeaning[]>([
  ["Tab", [{ kind: "moveCursorAndOpenEdit", direction: "next" }]],
  ["Shift+Tab", [{ kind: "moveCursorAndOpenEdit", direction: "previous" }]],
]);

/** Key bindings for a whole-row cursor. Because a row cursor has no columns, Tab and Shift+Tab move to the next or previous row, and Enter and Space work only on a row that is one control. */
const KEYS_ON_A_ROW: KeyMap = new Map<string, readonly KeyMeaning[]>([
  ...KEYS_ON_BOTH,
  ["ArrowRight", [{ kind: "setExpanded", isExpanded: true }]],
  ["ArrowLeft", [{ kind: "setExpanded", isExpanded: false }]],
  [" ", [{ kind: "toggleExpansion" }]],
  ["Enter", [{ kind: "toggleExpansion" }]],
  ["Tab", move("down")],
  ["Shift+Tab", move("up")],
]);
