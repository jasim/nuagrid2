// Bombadil browser properties for keyboard focus in the grid: the outer
// container is the grid's single tab stop (besides Retry buttons), and DOM
// focus tracks the cursor's cell while navigating.
//
// The `reach*` properties verify that a test run actually exercised the
// preconditions of the safety properties above them (`reached`).
import { always, eventually, next, type Formula } from "@antithesishq/bombadil";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import { lastAction, type LastAction } from "../extract/last-action.ts";
import { HOST_BUTTONS, KEY, OPPOSITE_ARROW } from "../lib/keyboard-actions.ts";
import {
  afterEachAction as afterEach,
  isClickOn,
  isClickOnA,
  isFocusMoveByUser,
  isKey,
  REACH_SECONDS,
  reached as reachedFrom,
} from "../lib/steps.ts";

/** Column whose cells render the row expansion chevron. */
const EXPANSION_COLUMN = "number";

const page = () => keyboard.current as KeyboardDigest;

type Step = (before: KeyboardDigest, action: LastAction, after: KeyboardDigest) => boolean;
const afterEachAction = (holds: Step): Formula => afterEach(page, holds);
const reached = (isCase: Step): Formula => reachedFrom(page, isCase);

export const tabStopsAreTheBoxAndRetry: Formula = always(() => {
  const { tabStops } = page();
  return tabStops.includes("box") && !tabStops.includes("other");
});

export const focusInGridIsOnCursorBoxOrRetry: Formula = always(() => page().focus !== "elsewhereInGrid");

const isEscapeOnCursor: Step = (before, action) => before.focus === "cursor" && isKey(action, KEY.Escape);

export const escapeGoesToTheBox: Formula = afterEachAction(
  (before, action, after) => !isEscapeOnCursor(before, action, after) || after.focus === "box",
);

const isTabFromTheBox: Step = (before, action) => before.focus === "box" && isKey(action, KEY.Tab);

export const tabFromTheBoxLeavesTheGrid: Formula = afterEachAction(
  (before, action, after) => !isTabFromTheBox(before, action, after) || after.focusedHostControl === "after-grid",
);

const isKeyOnTheBox: Step = (before, action) =>
  before.focus === "box" && action.kind === "key" && !isKey(action, KEY.Tab);

/** When focus is on the outer container, only movement keys move focus to the cursor; other keys keep focus on the container and do not toggle expansion. */
export const onlyMovementKeysLeaveTheBoxForTheCursor: Formula = afterEachAction((before, action, after) => {
  if (!isKeyOnTheBox(before, action, after)) return true;
  const isMovement = !isKey(action, KEY.Enter, KEY.Escape, KEY.Space);
  return (
    after.focus === (isMovement ? "cursor" : "box") &&
    (isMovement || before.expandedOrderKeys.length === after.expandedOrderKeys.length)
  );
});

/** When focus is on the cursor, any action that moves the cursor keeps DOM focus on the cursor (except Escape or clicking a host button). */
export const focusStaysWithTheCursor: Formula = afterEachAction(
  (before, action, after) =>
    before.focus !== "cursor" ||
    isKey(action, KEY.Escape) ||
    isClickOn(action, ...HOST_BUTTONS) ||
    after.focus === "cursor",
);

export const clickPutsCursorAndFocusOnTheCell: Formula = afterEachAction(
  (_before, action, after) =>
    !isClickOnA(action, "cell") || (isClickOn(action, after.cursor?.testId ?? "") && after.focus === "cursor"),
);

const oppositeOf = (action: LastAction) => (action.kind === "key" ? OPPOSITE_ARROW[action.code] : undefined);

/** Every arrow moves the cursor, at an edge too, where it goes around; the opposite one, pressed next, brings it back. */
export const oppositeArrowBringsTheCursorBack: Formula = always(() => {
  const start = page();
  return next(() => {
    const opposite = oppositeOf(lastAction.current as LastAction);
    if (start.focus !== "cursor" || opposite === undefined) return true;
    if (page().cursor?.testId === start.cursor?.testId) return false;
    return next(
      () => !isKey(lastAction.current as LastAction, opposite) || page().cursor?.testId === start.cursor?.testId,
    );
  });
});

const isHostControlClick: Step = (_before, action) => isClickOn(action, ...HOST_BUTTONS);

/** A host control has the focus once it is clicked, and until the user moves it. */
export const hostControlKeepsFocus: Formula = afterEachAction((before, action, after) => {
  if (isHostControlClick(before, action, after)) return isClickOn(action, after.focusedHostControl ?? "");
  return before.focus !== "host" || isFocusMoveByUser(action) || after.focusedHostControl === before.focusedHostControl;
});

const isCollapseOverCursor: Step = (before, action) =>
  before.focus === "cursor" &&
  before.cursor?.levelName === "lines" &&
  isClickOn(action, `chevron:${before.cursor.orderKey}`);

export const collapseOverCursorPutsItOnTheOrder: Formula = afterEachAction(
  (before, action, after) =>
    !isCollapseOverCursor(before, action, after) ||
    (after.cursor?.levelName === "orders" && after.cursor.rowKey === before.cursor?.orderKey),
);

const isExpansionKey: Step = (before, action) =>
  before.focus === "cursor" && before.cursor?.levelName === "orders" && isKey(action, KEY.Space, KEY.Enter);

/** Pressing Space or Enter on an order row toggles its details only when the cursor is on the expansion column. */
export const expansionKeyTogglesOnItsCellAlone: Formula = afterEachAction((before, action, after) => {
  if (!isExpansionKey(before, action, after) || !before.cursor) return true;
  const { orderKey, colId } = before.cursor;
  const isToggled = before.expandedOrderKeys.includes(orderKey) !== after.expandedOrderKeys.includes(orderKey);
  const isCursorKept =
    after.cursor?.levelName === "orders" && after.cursor.rowKey === orderKey && after.cursor.colId === colId;
  return isCursorKept && isToggled === (colId === EXPANSION_COLUMN);
});

export const reachTabFromTheBox: Formula = reached(isTabFromTheBox);
export const reachCollapseOverCursor: Formula = reached(isCollapseOverCursor);
export const reachExpansionKey: Formula = reached(
  (before, action, after) => isExpansionKey(before, action, after) && before.cursor?.colId === EXPANSION_COLUMN,
);
export const reachEscapeOnCursor: Formula = reached(isEscapeOnCursor);
export const reachKeyOnTheBox: Formula = reached(isKeyOnTheBox);
export const reachCellClick: Formula = reached((_before, action) => isClickOnA(action, "cell"));
export const reachHostControlClick: Formula = reached(isHostControlClick);
export const reachOppositeArrows: Formula = eventually(() => {
  const start = page();
  return next(() => {
    const opposite = oppositeOf(lastAction.current as LastAction);
    return (
      start.focus === "cursor" &&
      opposite !== undefined &&
      next(() => isKey(lastAction.current as LastAction, opposite))
    );
  });
}).within(REACH_SECONDS, "seconds");
