// The rules of keyboard focus in the grid. The grid's outermost box is its one
// tab stop; while the user moves, focus is on the cursor's cell and follows it.
//
// The `reach*` rules say that a run met the case a rule above them is about:
// a rule whose case never comes up passes without checking anything. They
// fail after `REACH_SECONDS`, so a shorter run does not decide them.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { keyboard, lastAction, type KeyboardDigest, type LastAction } from "../extract/keyboard.ts";
import { KEY } from "../lib/keyboard-actions.ts";

const REACH_SECONDS = 60;
/** The column whose cells draw the chevron. */
const EXPANSION_COLUMN = "number";
const HOST_BUTTONS = ["expand-all", "collapse-all", "after-grid"];

const page = () => keyboard.current as KeyboardDigest;
const isKey = (action: LastAction, ...codes: number[]) => action.kind === "key" && codes.includes(action.code);
const isClickOn = (action: LastAction, ...testIds: string[]) => action.kind === "click" && testIds.includes(action.testId);

/** For each action: what `holds` says of the page before it, the action, and the page after it. */
const afterEachAction = (holds: (before: KeyboardDigest, action: LastAction, after: KeyboardDigest) => boolean): Formula =>
  always(() => {
    const before = page();
    return next(() => holds(before, lastAction.current as LastAction, page()));
  });

/** Within `REACH_SECONDS`, some action is one that `isCase` says yes to. */
const reached = (isCase: (before: KeyboardDigest, action: LastAction) => boolean): Formula =>
  eventually(() => {
    const before = page();
    return next(() => isCase(before, lastAction.current as LastAction));
  }).within(REACH_SECONDS, "seconds");

export const tabStopsAreTheBoxAndRetry: Formula = always(() => {
  const { tabStops } = page();
  return tabStops.includes("box") && !tabStops.includes("other");
});

export const focusInGridIsOnCursorBoxOrRetry: Formula = always(() => page().focus !== "elsewhereInGrid");

export const escapeGoesToTheBox: Formula = afterEachAction(
  (before, action, after) => before.focus !== "cursor" || !isKey(action, KEY.Escape) || after.focus === "box",
);

const isTabFromTheBox = (before: KeyboardDigest, action: LastAction) => before.focus === "box" && isKey(action, KEY.Tab);

export const tabFromTheBoxLeavesTheGrid: Formula = afterEachAction(
  (before, action, after) => !isTabFromTheBox(before, action) || after.focus === "outside",
);

/** On the box a key that moves the cursor goes back to it, and no other key does. */
export const onlyMovementKeysLeaveTheBoxForTheCursor: Formula = afterEachAction((before, action, after) => {
  if (before.focus !== "box" || action.kind !== "key" || isKey(action, KEY.Tab)) return true;
  const isMovement = !isKey(action, KEY.Enter, KEY.Escape, KEY.Space);
  return after.focus === (isMovement ? "cursor" : "box") && (isMovement || before.expandedOrders.length === after.expandedOrders.length);
});

/** Whatever moves the cursor, its new cell has the focus its old one had. */
export const focusStaysWithTheCursor: Formula = afterEachAction(
  (before, action, after) =>
    before.focus !== "cursor" || isKey(action, KEY.Escape) || isClickOn(action, ...HOST_BUTTONS) || after.focus === "cursor",
);

const isCollapseOverCursor = (before: KeyboardDigest, action: LastAction) =>
  before.focus === "cursor" && before.cursor?.level === "lines" && isClickOn(action, `chevron:${before.cursor.orderKey}`);

export const collapseOverCursorPutsItOnTheOrder: Formula = afterEachAction(
  (before, action, after) =>
    !isCollapseOverCursor(before, action) || (after.cursor?.level === "orders" && after.cursor.rowKey === before.cursor?.orderKey),
);

const isExpansionKey = (before: KeyboardDigest, action: LastAction) =>
  before.focus === "cursor" && before.cursor?.level === "orders" && isKey(action, KEY.Space, KEY.Enter);

/** Space and Enter show or hide the lines of the cursor's order from the cell with the chevron, and do nothing from its other cells. */
export const expansionKeyTogglesOnItsCellAlone: Formula = afterEachAction((before, action, after) => {
  if (!isExpansionKey(before, action) || !before.cursor) return true;
  const { orderKey, colId } = before.cursor;
  const isToggled = before.expandedOrders.includes(orderKey) !== after.expandedOrders.includes(orderKey);
  const isCursorKept = after.cursor?.level === "orders" && after.cursor.rowKey === orderKey && after.cursor.colId === colId;
  return isCursorKept && isToggled === (colId === EXPANSION_COLUMN);
});

export const reachTabFromTheBox: Formula = reached(isTabFromTheBox);
export const reachCollapseOverCursor: Formula = reached(isCollapseOverCursor);
export const reachExpansionKey: Formula = reached(
  (before, action) => isExpansionKey(before, action) && before.cursor?.colId === EXPANSION_COLUMN,
);
