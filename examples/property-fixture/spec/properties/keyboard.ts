// Bombadil browser properties for keyboard focus in the grid: the outer
// container is the grid's single tab stop (besides Retry buttons), and DOM
// focus tracks the cursor's cell while navigating.
//
// The `reach*` properties verify that a test run actually exercised the
// preconditions of the safety properties above them (so a rule cannot pass
// vacuously). They fail if not reached within `REACH_SECONDS`.
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { keyboard, lastAction, type KeyboardDigest, type LastAction } from "../extract/keyboard.ts";
import { KEY } from "../lib/keyboard-actions.ts";

const REACH_SECONDS = 60;
/** Column whose cells render the row expansion chevron. */
const EXPANSION_COLUMN = "number";
const HOST_BUTTONS = ["expand-all", "collapse-all", "after-grid"];

const page = () => keyboard.current as KeyboardDigest;
const isKey = (action: LastAction, ...codes: number[]) => action.kind === "key" && codes.includes(action.code);
const isClickOn = (action: LastAction, ...testIds: string[]) => action.kind === "click" && testIds.includes(action.testId);

/** Asserts that `holds(before, action, after)` is true across every step. */
const afterEachAction = (holds: (before: KeyboardDigest, action: LastAction, after: KeyboardDigest) => boolean): Formula =>
  always(() => {
    const before = page();
    return next(() => holds(before, lastAction.current as LastAction, page()));
  });

/** Asserts that an action matching `isCase(before, action)` occurs within `REACH_SECONDS`. */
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

/** When focus is on the outer container, only movement keys move focus to the cursor; other keys keep focus on the container and do not toggle expansion. */
export const onlyMovementKeysLeaveTheBoxForTheCursor: Formula = afterEachAction((before, action, after) => {
  if (before.focus !== "box" || action.kind !== "key" || isKey(action, KEY.Tab)) return true;
  const isMovement = !isKey(action, KEY.Enter, KEY.Escape, KEY.Space);
  return after.focus === (isMovement ? "cursor" : "box") && (isMovement || before.expandedOrders.length === after.expandedOrders.length);
});

/** When focus is on the cursor, any action that moves the cursor keeps DOM focus on the cursor (except Escape or clicking a host button). */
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

/** Pressing Space or Enter on an order row toggles its details only when the cursor is on the expansion column. */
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
