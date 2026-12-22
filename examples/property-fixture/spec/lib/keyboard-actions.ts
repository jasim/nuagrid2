// What the user of the keyboard spec does: keys without modifiers, which is all
// `PressKey` can send, and clicks on cells, chevrons and the page's buttons.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import { keyboard, type ClickTarget, type KeyboardDigest } from "../extract/keyboard.ts";
import { wait } from "./actions.ts";

/** The codes `PressKey` takes, by the key's name. */
export const KEY = {
  Tab: 9, Enter: 13, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
} as const;

const press = (code: number): ActionTemplate => ({ PressKey: { code } });
const click = ({ testId, x, y }: ClickTarget): ActionTemplate => ({
  Click: {
    fingerprint: {
      testId, id: null, role: null, accessibleName: null, tag: "div", href: null, nameAttr: null,
      placeholder: null, inputType: null, textContent: null, structuralPath: null,
    },
    point: { x, y },
  },
});

const page = () => keyboard.current as KeyboardDigest;
const isInGrid = () => page().focus !== "outside";

const movingKeys = actions(() =>
  isInGrid()
    ? [KEY.ArrowDown, KEY.ArrowDown, KEY.ArrowDown, KEY.ArrowUp, KEY.ArrowUp, KEY.ArrowRight, KEY.ArrowLeft, KEY.ArrowLeft, KEY.Home, KEY.Home, KEY.End, KEY.PageUp, KEY.PageDown].map(press)
    : [],
);
/** Also from the page: Tab goes into the grid from the button before it. */
const tab = actions(() => [press(KEY.Tab)]);
const tabFromTheBox = actions(() => (page().focus === "box" ? [press(KEY.Tab)] : []));
const escape = actions(() => (isInGrid() ? [press(KEY.Escape)] : []));
const expansionKeys = actions(() => (isInGrid() ? [press(KEY.Space), press(KEY.Enter)] : []));
const cellClicks = actions(() => page().cells.map(click));
const chevronClicks = actions(() => page().chevrons.map(click));
/** The chevron of the order whose line the cursor is on, which hides the cursor's row. */
const chevronAboveCursor = actions(() => {
  const { cursor, chevrons } = page();
  return cursor?.level === "lines" ? chevrons.filter(({ testId }) => testId === `chevron:${cursor.orderKey}`).map(click) : [];
});
const buttonClicks = actions(() => page().buttons.map(click));

export const keyboardActions = weighted([
  [40, movingKeys],
  [8, tab],
  [10, tabFromTheBox],
  [6, escape],
  [12, expansionKeys],
  [8, cellClicks],
  [6, chevronClicks],
  [8, chevronAboveCursor],
  [4, buttonClicks],
  [1, wait],
]);
