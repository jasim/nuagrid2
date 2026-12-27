// How the user edits: opens an editor, types into it, and leaves it by a key or
// a click. Some of what is typed no number column can parse, and some of it the
// store refuses to save.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import { REFUSED_WORD } from "../../src/orders-store.ts";
import { editing, type EditingDigest } from "../extract/editing.ts";
import { keyboard, type ClickTarget, type KeyboardDigest } from "../extract/keyboard.ts";
import { wait } from "./actions.ts";
import { click, HOST_BUTTONS, KEY, press, refetchClicks } from "./keyboard-actions.ts";

const page = () => keyboard.current as KeyboardDigest;
const isEditing = () => (editing.current as EditingDigest).editedCell !== null;

/** On the cursor's cell: what Enter opens there, the columns say. */
export const openByKey = actions(() => (page().focus === "cursor" ? [press(KEY.Enter)] : []));
export const doubleClick = (target: ClickTarget): ActionTemplate => ({
  DoubleClick: (click(target) as Extract<ActionTemplate, { Click: unknown }>).Click,
});
const openByDoubleClick = actions(() => (isEditing() ? [] : page().cells.map(doubleClick)));

const textTyping = actions((): ActionTemplate[] =>
  (editing.current as EditingDigest).isEditorFocused
    ? ["7", "12", "abc", REFUSED_WORD].map((text) => ({ TypeText: { text: { Regexp: text } } }))
    : [],
);
export const leaveByKey = actions(() => (isEditing() ? [press(KEY.Tab), press(KEY.Enter)] : []));
export const cancel = actions(() => (isEditing() ? [press(KEY.Escape)] : []));
export const move = actions(() =>
  page().focus === "cursor" ? [KEY.ArrowDown, KEY.ArrowUp, KEY.ArrowRight, KEY.ArrowLeft].map(press) : [],
);
const cellClicks = actions(() => page().cells.map(click));
export const chevronClicks = actions(() => page().chevrons.map(click));
export const buttonClicks = actions(() =>
  page()
    .buttons.filter(({ testId }) => HOST_BUTTONS.includes(testId))
    .map(click),
);

export const editingActions = weighted([
  [20, openByKey],
  [10, openByDoubleClick],
  [40, textTyping],
  [16, leaveByKey],
  [6, cancel],
  [8, move],
  [10, cellClicks],
  [8, chevronClicks],
  [6, buttonClicks],
  [3, refetchClicks],
  [1, wait],
]);
