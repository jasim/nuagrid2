// A layout for the test page, which has none: happy-dom gives every element a height of 0
// and the page nothing to scroll. The heights of the parts of a grid are given by hand
// here, and everything else is as tall as what it holds, one child below another.

import { act } from "react";

/** In px. A header is 30 px tall, a level's label and its status band 20 and 40, and what is not a part of a grid is empty. */
export type PageLayoutOptions = {
  readonly windowHeight: number;
  readonly rowHeightOf: (row: Element) => number;
  /** A block that should be taller has no height, as in Firefox above about 17,900,000 px. */
  readonly tallestBlock?: number;
  /** Whether `body` is as tall as the window and scrolls, as some hosts have it, and not the window. */
  readonly isBodyScrollBox?: boolean;
  /** An element on the page that is `height` px tall and scrolls what it holds. */
  readonly scrollBox?: { readonly element: HTMLElement; readonly height: number };
};

export type PageLayout = {
  /** Scrolls the page as a user does, no further than its end, and lets the grid hear of it. */
  readonly scrollTo: (top: number) => void;
  readonly scrollTop: () => number;
  readonly pageHeight: () => number;
  /** From now on places are as inexact as in Firefox, where a row of 33 px that is 1,650,000 px away can seem 33.125 px tall. */
  readonly roundPlaces: () => void;
  readonly remove: () => void;
};

const PART_HEIGHTS: Readonly<Record<string, number>> = {
  "header-row": 30,
  "level-label-row": 20,
  "level-status": 40,
};

/** Lays the document out until `remove` is called. */
export function layOutPage({
  windowHeight,
  rowHeightOf,
  tallestBlock = 17_895_000,
  isBodyScrollBox = false,
  scrollBox,
}: PageLayoutOptions): PageLayout {
  const heightOf = (element: Element): number => {
    const part = element.getAttribute("data-grid-part") ?? "";
    if (part === "row") return rowHeightOf(element);
    if (part in PART_HEIGHTS) return PART_HEIGHTS[part];
    if (element === scrollBox?.element) return scrollBox.height;
    const { height, minHeight } = (element as HTMLElement).style;
    if (part === "spacer") {
      const blockHeight = Number.parseFloat(height) || 0;
      return blockHeight > tallestBlock ? 0 : blockHeight;
    }
    return Math.max(contentHeightOf(element), Number.parseFloat(minHeight) || 0);
  };
  const contentHeightOf = (element: Element): number =>
    [...element.children].reduce((sum, child) => sum + heightOf(child), 0);
  let boxScrolledTo = 0;
  const boxScrollTop = ({ element, height }: NonNullable<typeof scrollBox>) =>
    (boxScrolledTo = Math.max(0, Math.min(boxScrolledTo, contentHeightOf(element) - height)));
  /** From the top of the page. */
  const topOf = (element: Element): number => {
    let top = 0;
    for (let each: Element | null = element; each && each !== document.body; each = each.parentElement) {
      for (let above = each.previousElementSibling; above; above = above.previousElementSibling) top += heightOf(above);
      if (scrollBox && each.parentElement === scrollBox.element) top -= boxScrollTop(scrollBox);
    }
    return top;
  };

  const pageHeight = () => heightOf(document.body);
  let scrolledTo = 0;
  // Firefox keeps a place as a 32-bit number of sixtieths of a px, and tells it as a 32-bit number of px.
  let kept = (px: number): number => px;
  let told = (px: number): number => px;
  // As a browser does, it stops at the end of the page, and stays there when the page grows.
  const scrollTop = () => (scrolledTo = Math.max(0, Math.min(scrolledTo, pageHeight() - windowHeight)));
  const scrollPageTo = (top: number) => {
    scrolledTo = kept(top);
    scrollTop();
  };
  const page = isBodyScrollBox ? document.body : document.documentElement;
  if (isBodyScrollBox) {
    document.documentElement.style.overflowY = "hidden";
    document.body.style.overflowY = "auto";
  }
  const elementRect = Element.prototype.getBoundingClientRect;
  const scrollElementIntoView = Element.prototype.scrollIntoView;
  const windowHeightBefore = window.innerHeight;
  Element.prototype.getBoundingClientRect = function () {
    if (this === page) return new DOMRect(0, 0, 1000, windowHeight);
    return new DOMRect(0, told(kept(topOf(this) - scrollTop())), 1000, heightOf(this));
  };
  // Up and down only. A cell is as tall as its row, and keeps clear of the header as `grid.module.css` has it.
  Element.prototype.scrollIntoView = function (options) {
    const row = this.closest('[data-grid-part="row"]')!;
    const box = this.closest<HTMLElement>('[data-grid-depth="0"]')!;
    const headerHeight = Number.parseFloat(box.style.getPropertyValue("--nua-grid-sticky-header-height"));
    const [top, bottom] = [topOf(row) - headerHeight, topOf(row) + heightOf(row)];
    if ((options as ScrollIntoViewOptions).block === "start" || top < scrollTop()) scrollPageTo(top);
    else if (bottom > scrollTop() + windowHeight) scrollPageTo(bottom - windowHeight);
  };
  Object.defineProperty(window, "innerHeight", { configurable: true, value: windowHeight });
  Object.defineProperties(page, {
    clientHeight: { configurable: true, get: () => windowHeight },
    scrollHeight: { configurable: true, get: pageHeight },
    scrollTop: { configurable: true, get: () => told(scrollTop()) },
    scrollTo: { configurable: true, value: ({ top }: { readonly top: number }) => scrollPageTo(top) },
  });
  if (scrollBox) {
    const { element, height } = scrollBox;
    element.style.overflowY = "auto";
    Object.defineProperties(element, {
      clientHeight: { get: () => height },
      scrollHeight: { get: () => Math.max(height, contentHeightOf(element)) },
      scrollTop: { get: () => boxScrollTop(scrollBox) },
      scrollTo: { value: ({ top }: { readonly top: number }) => void (boxScrolledTo = top) },
    });
  }

  return {
    scrollTo(top) {
      scrollPageTo(top);
      act(() => void document.dispatchEvent(new Event("scroll")));
    },
    scrollTop,
    pageHeight,
    roundPlaces() {
      kept = (px) => Math.fround(px * 60) / 60;
      told = Math.fround;
    },
    remove() {
      for (const each of [document.documentElement, document.body]) each.style.overflowY = "";
      Element.prototype.getBoundingClientRect = elementRect;
      Element.prototype.scrollIntoView = scrollElementIntoView;
      Object.defineProperty(window, "innerHeight", { configurable: true, value: windowHeightBefore });
      for (const name of ["clientHeight", "scrollHeight", "scrollTop", "scrollTo"] as const) {
        delete (page as unknown as Record<string, unknown>)[name];
      }
    },
  };
}
