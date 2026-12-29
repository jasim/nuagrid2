// How many rows Page Down and Page Up go by. The core moves the cursor by a number of
// rows, and only the page knows how many of them make one view: rows differ in height,
// and headings stand between the rows of different levels.

import { canHoldCursor, type RowKind } from "../../core/shared";
import { outermostBoxOf, rootHeaderHeightOf } from "./dom-targets";
import { viewAround, type RowViewport } from "./row-viewport";

export type PageDirection = "down" | "up";

/**
 * How many rows below or above the cursor's row fit whole in one view, which is what can
 * be seen of the grid under its sticky header. They are rows of any level that can hold
 * the cursor, and at least 1 is counted. The count is of what is on the page now: the
 * rows under an order that is still loading are not in it, and the cursor passes them.
 *
 * `rowViewport` is null in a grid that has every row mounted. In any other grid the rows
 * that the key goes by may not be mounted, and the levels under them not open, which the
 * core would then pass over. So the grid is first scrolled until they are in view and
 * they are mounted there. After the count the grid is scrolled back as far as the last of
 * them stays in view, so that a page key scrolls no further than any other key that leads
 * to that row. That is up and down only: `scrollIntoView` would also scroll sideways, to
 * the start of a row of lines, which stands further in than its order.
 */
export function pageRowCountAt(
  cursorElement: Element | null,
  direction: PageDirection,
  rowViewport: RowViewport | null,
): number {
  const row = cursorElement?.closest(ROW_SELECTOR);
  const box = row && outermostBoxOf(row);
  if (!row || !box || row.getBoundingClientRect().height === 0) return 1;
  const cursorAt = row === cursorElement ? "row" : "cell";
  const { top, bottom: viewBottom } = viewAround(box.firstElementChild!);
  const viewTop = top + rootHeaderHeightOf(box);
  const rowsThatFit = () => rowsWithin(box, row, direction, viewBottom - viewTop, cursorAt);
  if (rowViewport === null) return Math.max(1, rowsThatFit().length);

  const isDown = direction === "down";
  const rowTopBefore = row.getBoundingClientRect().top;
  const listScrollBefore = rowViewport.listScroll();
  rowViewport.mountRowsAroundCursor(row, () => {
    const { top, bottom } = row.getBoundingClientRect();
    rowViewport.scrollBy(isDown ? bottom - viewTop : top - viewBottom);
  });

  const rows = rowsThatFit();
  const last = rows.at(-1)?.getBoundingClientRect();
  const distanceBack = row.getBoundingClientRect().top - rowTopBefore;
  if (!last) {
    // The key may move nothing now, and then no render follows that would mount the rows there again.
    rowViewport.scrollListTo(listScrollBefore);
    return 1;
  }
  if (isDown) rowViewport.scrollBy(Math.max(Math.min(distanceBack, 0), last.bottom - viewBottom));
  else rowViewport.scrollBy(Math.min(Math.max(distanceBack, 0), last.top - viewTop));
  return rows.length;
}

const ROW_SELECTOR = '[data-grid-part="row"]';

/** Places are rounded, so a row that fits exactly can seem to be a little too far away. */
const ROUNDING = 0.5;

/** The rows after or before `row`, nearest first, that can hold the cursor and end within `height` px of it. */
function rowsWithin(
  box: Element,
  row: Element,
  direction: PageDirection,
  height: number,
  cursorAt: "row" | "cell",
): readonly Element[] {
  // In the order of the page, whatever level each is of.
  const mounted = [...box.querySelectorAll(ROW_SELECTOR)];
  const index = mounted.indexOf(row);
  const beside = direction === "down" ? mounted.slice(index + 1) : mounted.slice(0, index).reverse();
  const start = row.getBoundingClientRect();
  const firstTooFar = beside.findIndex((each) => {
    const { top, bottom } = each.getBoundingClientRect();
    return (direction === "down" ? bottom - start.bottom : start.top - top) > height + ROUNDING;
  });
  return beside
    .slice(0, firstTooFar < 0 ? undefined : firstTooFar)
    .filter((each) => canHoldCursor(each.getAttribute("data-row-kind") as RowKind, cursorAt));
}
