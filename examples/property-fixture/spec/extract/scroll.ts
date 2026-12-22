// Where the scroll box stands, and whether the cursor's cell can be seen in it.
import { extract, type State } from "@antithesishq/bombadil/browser";

export type ScrollDigest = {
  top: number;
  left: number;
  /** As far as the browser lets the box scroll. */
  maxTop: number;
  maxLeft: number;
  /** The cursor's whole cell is inside the box, below the grid's header. */
  isCursorInView: boolean;
};

/** Layout may round an edge by less than this. */
const PIXEL = 1;

export const scroll = extract(({ document }: State): ScrollDigest => {
  const box = document.querySelector('[data-testid="scroll-box"]')!;
  const { left, top } = box.getBoundingClientRect();
  const view = { left: left + box.clientLeft, top: top + box.clientTop };
  // The first header is the outermost level's, which stays at the top.
  const headerBottom = box.querySelector('[data-grid-part="header"]')?.getBoundingClientRect().bottom ?? view.top;
  const cell = box.querySelector('[data-cursor="true"]')?.getBoundingClientRect();
  return {
    top: box.scrollTop,
    left: box.scrollLeft,
    maxTop: box.scrollHeight - box.clientHeight,
    maxLeft: box.scrollWidth - box.clientWidth,
    isCursorInView:
      cell !== undefined &&
      cell.top >= Math.max(view.top, headerBottom) - PIXEL &&
      cell.bottom <= view.top + box.clientHeight + PIXEL &&
      cell.left >= view.left - PIXEL &&
      cell.right <= view.left + box.clientWidth + PIXEL,
  };
});
