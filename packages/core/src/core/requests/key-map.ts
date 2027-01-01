// Chord-to-action key map for `pressKey` commands (cursor navigation, cell
// editing, cell actions, row/detail expansion, and opening a row).
//
// Keys are matched by modifier chord in fixed tables, so unlisted keys or
// chords with extra modifiers return no meanings and are not consumed.
// Alt+ArrowDown is intentionally unbound, because the renderer opens the menu
// of the cursor's column by it, which changes nothing here. On a cell cursor, the arrow, Home, End and page keys extend the range
// with Shift, Ctrl with an arrow leads to the end of the row or of the grid, Shift+Space selects rows, and any other single printable character
// without Ctrl, Alt or Meta appends a `"type"`
// `openEdit` candidate after any table binding. On a whole row, the keys that lead to
// another row extend the run of selected rows with Shift.
//
// Ctrl and Cmd are one modifier here, except with Left and Right. Cmd+Left and
// Cmd+Right go back and forward in the browser's history, and stay the browser's.
//
// Boundary: this module only maps a key press to candidate `KeyMeaning`s in
// priority order, and `parseInput` selects the first meaning that the cursor's
// cell or row supports. Keys that depend solely on DOM focus (Escape back to
// the grid container, Tab out of the container, Enter/Space on a Retry button)
// are handled in the renderer's `routeKeyDown`. Inside an open editor, every
// key except Tab and Shift+Tab belongs to the editor component (which sends
// `commitEdit` on Enter and `cancelEdit` on Escape).

import type { RangeDirection } from "../cell-range";
import type { CursorLocation } from "../cursor";
import type { RunDirection } from "../movement";
import type { CellEditorStart, NavigationDirection } from "../shared";
import type { GridCommand } from "./commands";

// ============================================================================
// Types
// ============================================================================

/** Candidate action produced by `meaningsOfKey` for `parseInput` to test in order. */
export type KeyMeaning =
  | { readonly kind: "moveCursor"; readonly direction: NavigationDirection }
  /** Move the end of the range that the cursor is on, or begin a range at the cursor's cell. */
  | { readonly kind: "extendRange"; readonly direction: RangeDirection }
  /** Empty the cells of the range, or the cursor's cell when there is none. */
  | { readonly kind: "clearCells" }
  /** Select the rows from the start of the run to the one that `direction` leads to, and no others, in a grid of `interactionMode: "row"`. */
  | { readonly kind: "extendRowSelection"; readonly direction: RunDirection }
  /** End the range and leave the cursor. With no range the key is not consumed. */
  | { readonly kind: "clearRange" }
  /** Select the rows of the range, or the cursor's row when there is none, and deselect them when all are selected. */
  | { readonly kind: "toggleRowsSelected" }
  /** Commit the open edit, move in `direction`, and open an editor on the destination cell if editable (Tab / Shift+Tab in an editor). */
  | { readonly kind: "moveCursorAndOpenEdit"; readonly direction: NavigationDirection }
  /** Open the cell editor on the cursor's cell using `start`. */
  | { readonly kind: "openEdit"; readonly start: CellEditorStart }
  /** Run the action of the cursor's cell, when its column has one that is available on the row. */
  | { readonly kind: "activateCell" }
  /** Open the cursor's row, in a level that Enter opens the rows of. */
  | { readonly kind: "activateRow" }
  /** Toggle outline row expansion (or detail expansion if the row has no child rows) when the cursor is at an expansion control. */
  | { readonly kind: "toggleExpansion" }
  /** Explicitly expand or collapse outline child rows (or detail levels if none). */
  | { readonly kind: "setExpanded"; readonly isExpanded: boolean }
  /** Consume the key without acting when the cursor sits on a cell with `hasExpansionControl` on a non-expandable row, so Space does not open a text editor there. */
  | { readonly kind: "doNothingAtExpansionControl" };

/** Narrowed `"pressKey"` command type accepted by `meaningsOfKey`. */
export type KeyCommand = Extract<GridCommand, { do: "pressKey" }>;

// ============================================================================
// Reads
// ============================================================================

/**
 * Returns the ordered candidate `KeyMeaning`s for `command` given the current
 * cursor mode (`at`), or an empty array if unbound. When `at` is `"none"` or
 * `command.pressedOn` is `"grid"`, only the meanings that move the cursor are returned.
 */
export function meaningsOfKey(command: KeyCommand, at: CursorLocation["at"]): readonly KeyMeaning[] {
  if (command.hasMeta && ["ArrowLeft", "ArrowRight"].includes(command.key)) return NO_MEANING;
  const chord = `${command.hasControl || command.hasMeta ? "Ctrl+" : ""}${command.hasAlt ? "Alt+" : ""}${command.hasShift ? "Shift+" : ""}${command.key}`;
  if (command.pressedOn === "editor") return KEYS_IN_AN_EDITOR.get(chord) ?? NO_MEANING;
  const meanings = (at === "row" ? KEYS_ON_A_ROW : KEYS_ON_A_CELL).get(chord) ?? NO_MEANING;
  if (at === "none" || command.pressedOn === "grid")
    return meanings.filter(({ kind }) => ["moveCursor", "extendRange", "extendRowSelection"].includes(kind));
  return at === "cell" && isTypedCharacter(command)
    ? [...meanings, { kind: "openEdit", start: { kind: "type", typedSeed: command.key } }]
    : meanings;
}

// ============================================================================
// Internal
// ============================================================================

/** Whether the key types one character. Named keys ("Enter", "F2") are longer, and Shift+Space selects rows. */
function isTypedCharacter({ key, hasShift, hasControl, hasMeta, hasAlt }: KeyCommand): boolean {
  return [...key].length === 1 && !hasControl && !hasMeta && !hasAlt && !(key === " " && hasShift);
}

const NO_MEANING: readonly KeyMeaning[] = [];

type KeyBinding = readonly [chord: string, meanings: readonly KeyMeaning[]];
type KeyMap = ReadonlyMap<string, readonly KeyMeaning[]>;

const move = (direction: NavigationDirection): readonly KeyMeaning[] => [{ kind: "moveCursor", direction }];

const extend = (direction: RangeDirection): readonly KeyMeaning[] => [{ kind: "extendRange", direction }];

const extendRows = (direction: RunDirection): readonly KeyMeaning[] => [{ kind: "extendRowSelection", direction }];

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
  ["Tab", move("next")],
  ["Shift+Tab", move("previous")],
  ["Shift+ ", [{ kind: "toggleRowsSelected" }]],
];

const KEYS_ON_A_CELL: KeyMap = new Map<string, readonly KeyMeaning[]>([
  ...KEYS_ON_BOTH,
  ["ArrowRight", move("right")],
  ["ArrowLeft", move("left")],
  ["Ctrl+ArrowRight", move("rowEnd")],
  ["Ctrl+ArrowLeft", move("rowStart")],
  ["Shift+ArrowDown", extend("down")],
  ["Shift+ArrowUp", extend("up")],
  ["Shift+ArrowRight", extend("right")],
  ["Shift+ArrowLeft", extend("left")],
  ["Shift+Home", extend("rowStart")],
  ["Shift+End", extend("rowEnd")],
  ["Shift+PageDown", extend("pageDown")],
  ["Shift+PageUp", extend("pageUp")],
  ["Ctrl+Shift+Home", extend("start")],
  ["Ctrl+Shift+ArrowUp", extend("start")],
  ["Ctrl+Shift+End", extend("end")],
  ["Ctrl+Shift+ArrowDown", extend("end")],
  ["Ctrl+Shift+ArrowRight", extend("rowEnd")],
  ["Ctrl+Shift+ArrowLeft", extend("rowStart")],
  ["Delete", [{ kind: "clearCells" }]],
  ["Backspace", [{ kind: "clearCells" }]],
  ["Escape", [{ kind: "clearRange" }]],
  // In an expansion-control column, consume Space even on non-expandable rows so it never opens a text editor by mistake, while elsewhere Space runs the cell's action, or falls through as a typed character.
  [" ", [{ kind: "toggleExpansion" }, { kind: "doNothingAtExpansionControl" }, { kind: "activateCell" }]],
  [
    "Enter",
    [
      { kind: "openEdit", start: { kind: "enter" } },
      { kind: "activateCell" },
      { kind: "toggleExpansion" },
      { kind: "activateRow" },
    ],
  ],
]);

const KEYS_IN_AN_EDITOR: KeyMap = new Map<string, readonly KeyMeaning[]>([
  ["Tab", [{ kind: "moveCursorAndOpenEdit", direction: "next" }]],
  ["Shift+Tab", [{ kind: "moveCursorAndOpenEdit", direction: "previous" }]],
]);

/** Key bindings for a whole-row cursor. Space works only on a row that is one control, and Enter also on a row that it opens. */
const KEYS_ON_A_ROW: KeyMap = new Map<string, readonly KeyMeaning[]>([
  ...KEYS_ON_BOTH,
  ["Shift+ArrowDown", extendRows("down")],
  ["Shift+ArrowUp", extendRows("up")],
  ["Shift+PageDown", extendRows("pageDown")],
  ["Shift+PageUp", extendRows("pageUp")],
  ["Ctrl+Shift+Home", extendRows("start")],
  ["Ctrl+Shift+ArrowUp", extendRows("start")],
  ["Ctrl+Shift+End", extendRows("end")],
  ["Ctrl+Shift+ArrowDown", extendRows("end")],
  ["ArrowRight", [{ kind: "setExpanded", isExpanded: true }]],
  ["ArrowLeft", [{ kind: "setExpanded", isExpanded: false }]],
  [" ", [{ kind: "toggleExpansion" }]],
  ["Enter", [{ kind: "toggleExpansion" }, { kind: "activateRow" }]],
]);
