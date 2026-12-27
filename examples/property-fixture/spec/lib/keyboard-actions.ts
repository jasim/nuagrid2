// Bombadil action generators for the keyboard property spec: unmodified key
// presses (the only form `PressKey` supports) and clicks on cells, chevrons,
// and host buttons.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import { keyboard, type ClickTarget, type KeyboardDigest } from "../extract/keyboard.ts";
import { wait } from "./actions.ts";

/** Key codes accepted by Bombadil's `PressKey` action. */
export const KEY = {
  Tab: 9,
  Enter: 13,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
} as const;

/** For each arrow key, the one that goes the other way. */
export const OPPOSITE_ARROW: Readonly<Record<number, number>> = {
  [KEY.ArrowLeft]: KEY.ArrowRight,
  [KEY.ArrowRight]: KEY.ArrowLeft,
  [KEY.ArrowUp]: KEY.ArrowDown,
  [KEY.ArrowDown]: KEY.ArrowUp,
};

/** The host's buttons, by `data-testid`, that take keyboard focus when they are clicked. */
export const HOST_BUTTONS = ["expand-all", "collapse-all", "after-grid"];
/** The host's button that leaves the focus where it is. */
export const REFETCH_BUTTON = "refetch-orders";

export const press = (code: number): ActionTemplate => ({ PressKey: { code } });
export const click = ({ testId, x, y }: ClickTarget): ActionTemplate => ({
  Click: {
    fingerprint: {
      testId,
      id: null,
      role: null,
      accessibleName: null,
      tag: "div",
      href: null,
      nameAttr: null,
      placeholder: null,
      inputType: null,
      textContent: null,
      structuralPath: null,
    },
    point: { x, y },
  },
});

const page = () => keyboard.current as KeyboardDigest;
const isInGrid = () => page().focus !== "host" && page().focus !== "body";

const movingKeys = actions(() =>
  isInGrid()
    ? [
        KEY.ArrowDown,
        KEY.ArrowDown,
        KEY.ArrowDown,
        KEY.ArrowUp,
        KEY.ArrowUp,
        KEY.ArrowRight,
        KEY.ArrowLeft,
        KEY.ArrowLeft,
        KEY.Home,
        KEY.Home,
        KEY.End,
        KEY.PageUp,
        KEY.PageDown,
      ].map(press)
    : [],
);
/** Pressing Tab also works from outside the grid (for example, moving focus from the button before the grid onto the grid). */
const tab = actions(() => [press(KEY.Tab)]);
const tabFromTheBox = actions(() => (page().focus === "box" ? [press(KEY.Tab)] : []));
const escape = actions(() => (isInGrid() ? [press(KEY.Escape)] : []));
const expansionKeys = actions(() => (isInGrid() ? [press(KEY.Space), press(KEY.Enter)] : []));
/** Works the host button that has the focus, which moves or hides rows while the focus is outside the grid. */
const hostButtonKey = actions(() => (HOST_BUTTONS.includes(page().focusedHostControl ?? "") ? [press(KEY.Space)] : []));
const cellClicks = actions(() => page().cells.map(click));
const chevronClicks = actions(() => page().chevrons.map(click));
/** Clicks the expand chevron of the parent order above the cursor's line item, collapsing the cursor's level. */
const chevronAboveCursor = actions(() => {
  const { cursor, chevrons } = page();
  return cursor?.levelName === "lines"
    ? chevrons.filter(({ testId }) => testId === `chevron:${cursor.orderKey}`).map(click)
    : [];
});
const buttonClicks = actions(() =>
  page()
    .buttons.filter(({ testId }) => HOST_BUTTONS.includes(testId))
    .map(click),
);
export const refetchClicks = actions(() =>
  page()
    .buttons.filter(({ testId }) => testId === REFETCH_BUTTON)
    .map(click),
);

export const keyboardActions = weighted([
  [40, movingKeys],
  [8, tab],
  [10, tabFromTheBox],
  [6, escape],
  [12, expansionKeys],
  [6, hostButtonKey],
  [8, cellClicks],
  [6, chevronClicks],
  [8, chevronAboveCursor],
  [4, buttonClicks],
  [1, wait],
]);
