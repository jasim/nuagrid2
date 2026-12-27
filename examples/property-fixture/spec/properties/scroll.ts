// Bombadil browser properties for scrolling, in a box smaller than the grid
// both ways. They read only what is mounted.
import type { Formula } from "@antithesishq/bombadil";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import type { LastAction } from "../extract/last-action.ts";
import { scroll, type ScrollDigest } from "../extract/scroll.ts";
import { REFETCH_BUTTON } from "../lib/keyboard-actions.ts";
import { CHANGE_ROWS } from "../lib/loading-actions.ts";
import { afterEachAction, isClickOn, isClickOnA, reached } from "../lib/steps.ts";

type Page = ScrollDigest & Pick<KeyboardDigest, "cursor" | "focus" | "expandedOrderKeys">;
type Step = (before: Page, action: LastAction, after: Page) => boolean;

const page = (): Page => {
  const { cursor, focus, expandedOrderKeys } = keyboard.current as KeyboardDigest;
  return { ...(scroll.current as ScrollDigest), cursor, focus, expandedOrderKeys };
};

const isScrolled = ({ top, left }: Page) => top > 0 && left > 0;
const isPress: Step = (_before, action) => isClickOnA(action, "cell");
const isCollapse: Step = (before, _action, after) => after.expandedOrderKeys.length < before.expandedOrderKeys.length;
const isExpansion: Step = (before, _action, after) => after.expandedOrderKeys.length > before.expandedOrderKeys.length;
const isRefresh: Step = (_before, action) =>
  isClickOn(action, REFETCH_BUTTON) || (action.kind === "custom" && action.name === CHANGE_ROWS);

/** A key that moves the cursor, or goes back to it from the outermost box. */
const isKeyToCursor: Step = (before, action, after) =>
  action.kind === "key" &&
  after.focus === "cursor" &&
  (before.focus === "box" || before.cursor?.testId !== after.cursor?.testId);

export const keyBringsTheCursorsWholeCellIntoView: Formula = afterEachAction(
  page,
  (before, action, after) => !isKeyToCursor(before, action, after) || after.isCursorInView,
);

/**
 * The box stays where it was, or as near as the browser lets it once what it
 * holds is smaller. An expansion or a collapse is known by what is drawn, not by
 * what was pressed: Space on a cell that expands nothing is left to the browser,
 * which scrolls by it.
 *
 * Expand all and Collapse all are included, also when they change heights above
 * the view. A virtualized grid that keeps the rows in view in place then would
 * have to change this rule, on purpose.
 */
export const pressRefreshExpansionAndCollapseDoNotScroll: Formula = afterEachAction(page, (before, action, after) => {
  if (![isPress, isRefresh, isExpansion, isCollapse].some((isCase) => isCase(before, action, after))) return true;
  return after.top === Math.min(before.top, after.maxTop) && after.left === Math.min(before.left, after.maxLeft);
});

export const reachKeyThatScrolls: Formula = reached(
  page,
  (before, action, after) =>
    isKeyToCursor(before, action, after) && before.top !== after.top && before.left !== after.left,
);
export const reachPressWhileScrolled: Formula = reached(
  page,
  (before, action, after) => isPress(before, action, after) && isScrolled(before),
);
export const reachPressOnACellPartlyInView: Formula = reached(
  page,
  (before, action, after) => isPress(before, action, after) && !after.isCursorInView,
);
export const reachRefreshWhileScrolled: Formula = reached(
  page,
  (before, action, after) => isRefresh(before, action, after) && isScrolled(before),
);
export const reachCollapseThatClamps: Formula = reached(
  page,
  (before, action, after) => isCollapse(before, action, after) && before.top > after.maxTop,
);
export const reachCollapseAllWhileScrolled: Formula = reached(
  page,
  (before, action, after) =>
    isClickOn(action, "collapse-all") && isCollapse(before, action, after) && isScrolled(before),
);
export const reachToggleByKeyWhileScrolled: Formula = reached(
  page,
  (before, action, after) =>
    action.kind === "key" &&
    (isExpansion(before, action, after) || isCollapse(before, action, after)) &&
    isScrolled(before),
);
