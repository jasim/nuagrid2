// Which part of the page the user can see of one grid, and the lists of the grid
// that mount only their rows in it. It is used in a grid created with
// `mountedRows: "reported"` alone.
//
// Each list (`LevelRows`) decides which of its own rows it mounts. `RowViewport` has
// what the lists cannot have each for itself: the one listener for scrolls and
// changes of size, the scroll position, and the lists of the levels under a row,
// whose heights the list of that row needs.
//
// What is in view is the window, cut by each element around the grid that hides
// what overflows it. So it does not matter whether the grid scrolls in a box of the
// host, in its own, or with the page.
//
// One change is not noticed: when the grid moves on the page and neither a scroll nor a
// change of size comes with it, as when a panel above the grid closes on a page that
// scrolls as a whole. If the panel was taller than the ten rows that are mounted beyond
// the view, the bottom of the view stays empty until the next scroll.
//
// The outermost list is drawn shorter than it is when it is very tall (`tall-list.ts`).
// `RowViewport` knows how far it is ahead of the scroll box, and counts every scroll
// position as if the list were drawn whole: `scrollTop` of the box and `listAheadBy`
// together. Only where it reads or moves the box does it tell the two apart, and of the
// lists only the outermost one is told how to draw itself.
//
// After a scroll the lists that take another range are rendered inside `flushSync`,
// so the new rows are in the frame that shows the new scroll position. `LevelRows`
// measures them in its layout effects, which `flushSync` waits for too.

import { createContext, useContext } from "react";
import { flushSync } from "react-dom";
import { ListedRows, type RowSequence } from "../../core/listed-rows";
import { LevelPath, type RowId } from "../../core/shared";
import type { MountedRange } from "../../core/transition";
import { RowHeights } from "./row-heights";
import { listAheadByAfterMove, listAheadByAtOffset, listAheadByAtPlace, type ListHeights } from "./tall-list";

/** A stretch of the page, in px from the top of the window. */
export type PageSpan = { readonly top: number; readonly bottom: number };

/** A mounted list, as it was last rendered. */
export type MountedList = ListHeights & {
  /** The element that holds the rows. */
  readonly body: Element;
  /** False while `listHeight`, or the height of the details its rows show, is a guess. */
  readonly isMeasured: boolean;
  /** Chooses the row that stays where it is in `view` until the next scroll (`positionToHold`). */
  readonly holdRowIn: (view: PageSpan) => void;
  /** Holds the row that the cursor is on or under in place of that one. In a list without such a row none is held. */
  readonly holdCursorRow: () => void;
  /** Whether the held row is `rowId`. */
  readonly isRowHeld: (rowId: RowId) => boolean;
  /** Reports and mounts another range when a row in `view` is not mounted. */
  readonly mountRowsIn: (view: PageSpan) => void;
  /** Stores the heights of the mounted rows, and renders the list again if one changed. */
  readonly measureRows: () => void;
  /** Renders the list, which then measures its rows. */
  readonly renderAgain: () => void;
};

/** How the outermost list is scrolled: how far it is ahead of the scroll box, and the position of the box as if the list were drawn whole. */
export type ListScroll = { readonly listAheadBy: number; readonly scrollTop: number };

/** One for each grid, given to its lists by `RowViewportContext`. It listens for as long as a list is mounted. */
export class RowViewport {
  private readonly lists = new Map<LevelPath, MountedList>();
  /** The list of the root level, or `null` while it is not mounted. */
  private outermostList: MountedList | null = null;
  /** How far the outermost list, as it is drawn now, is ahead of the scroll box, in px. 0 unless it is too tall. */
  private listAheadBy = 0;
  /** The same for the cursor's row, which is drawn away from its place where that is outside the list as drawn (`cursorRowAheadByBeside` in `tall-list.ts`). */
  private cursorRowAheadBy = 0;
  /** Set by the commit that drew the outermost list, or the cursor's row in it, at another place, until its layout effects. */
  private hasListMoved = false;
  /** `listAheadBy` for the next render of the outermost list, which reads this. */
  listAheadByDue = 0;
  /** The `scrollTop` of the box that the grid has dealt with. What it differs by at a scroll event is how far the user moved it. */
  private scrollTopSeen = 0;
  /** The elements around the lists, the grid's own among them, that hide what overflows them vertically. The innermost is first. */
  private clippingElements: readonly Element[] = [];
  private resizeObserver: ResizeObserver | null = null;
  /**
   * Where to scroll once the lists are rendered with the heights measured last, or null when
   * none changed. This and `scrollTopInEvent` count as if the outermost list were drawn whole.
   */
  private scrollTopDue: number | null = null;
  /**
   * Where the box should stand while an event is dealt with, and null between events. The
   * box can stand higher: the browser moves it up at once when rows that turn out shorter
   * than their block bring the end of the page up to it.
   */
  private scrollTopInEvent: number | null = null;
  /** How many renders in a row the lists asked for, each to correct the one before. See `requestPass`. */
  private passCount = 0;
  private isPassRequested = false;
  /** Set by the first list of a commit, until the layout effects of that commit. */
  private isPassCounted = false;
  private continuation: number | null = null;
  private listening = new AbortController();

  /** The part of the page in which rows can be seen. Empty, at an edge of the scroll box, while that is out of the window. */
  inView(): PageSpan {
    return viewWithin(this.clippingElements);
  }

  /** Whether `element`, on which the cursor is, is further out of view than the view is high, or is not drawn at its place (`cursorRowAheadBy`). */
  isFarFromView(element: Element): boolean {
    if (this.cursorRowAheadBy !== this.listAheadBy) return true;
    const { top, bottom } = this.inView();
    const box = element.getBoundingClientRect();
    return Math.max(box.top - bottom, top - box.bottom) > bottom - top;
  }

  /** The list of the level at `path`, or `undefined` when it is not mounted. */
  listAt(path: LevelPath): MountedList | undefined {
    return this.lists.get(path);
  }

  /**
   * Stores the list at `path` as it was just rendered. When its height is another
   * than before, the list whose row it is under is rendered again, to measure that row.
   */
  setList(path: LevelPath, list: MountedList): void {
    const before = this.lists.get(path);
    if (this.lists.size === 0) this.startListening(list.body);
    if (!before) this.resizeObserver?.observe(list.body);
    this.lists.set(path, list);
    const parentPath = LevelPath.parent(path)?.parentPath;
    if (!parentPath) this.outermostList = list;
    if (before?.listHeight === list.listHeight && before.isMeasured === list.isMeasured) return;
    if (parentPath) this.lists.get(parentPath)?.renderAgain();
  }

  removeList(path: LevelPath): void {
    const list = this.lists.get(path);
    if (list) this.resizeObserver?.unobserve(list.body);
    this.lists.delete(path);
    if (list === this.outermostList) this.outermostList = null;
    if (this.lists.size === 0) this.stopListening();
  }

  /**
   * Runs `setState`, which renders lists again to correct what the last render showed. All
   * that a list renders for its measurements goes through here.
   *
   * One event leads to `MOST_PASSES` renders in a row at the most, whatever the heights are.
   * What is still to be corrected then goes on in the next frame, as a new event. So wrong
   * estimates can take a few frames to settle, but React never stops with an error, which
   * would take the grid off the page. The frame decides nothing that is true: if it never
   * comes, the page is left as by a scroll event that was dropped, and the next one puts it
   * right.
   */
  requestPass(setState: () => void): void {
    if (this.passCount < MOST_PASSES) {
      this.isPassRequested = true;
      setState();
      return;
    }
    this.continuation ??= requestAnimationFrame(() => {
      this.continuation = null;
      this.renderInPlace(() => {
        for (const list of this.lists.values()) list.renderAgain();
      });
    });
  }

  /**
   * Counts a commit once, for the insertion effect of each list in it: React runs all of
   * these before the first layout effect. A commit that no list asked for starts the count again.
   */
  countPass(): void {
    if (this.isPassCounted) return;
    this.passCount = this.isPassRequested ? this.passCount + 1 : 0;
    this.isPassRequested = false;
    this.isPassCounted = true;
  }

  /**
   * Stores how far ahead the outermost list, and the cursor's row in it, are drawn by this
   * commit. For the insertion effect of that list, because the layout effects of every list count with it.
   */
  recordListAhead(listAheadBy: number, cursorRowAheadBy: number): void {
    this.hasListMoved = listAheadBy !== this.listAheadBy || cursorRowAheadBy !== this.cursorRowAheadBy;
    this.listAheadBy = listAheadBy;
    this.cursorRowAheadBy = cursorRowAheadBy;
  }

  /**
   * Checks how far the outermost list is ahead, now that its rows are measured. Returns
   * `true` when the list has to be rendered again at another place, to which the box is then
   * scrolled. `view` is what is in view of the list now. During an event the box counts as
   * where it should stand, because rows still to be measured can have made the page too short for that.
   */
  correctListAhead(heights: ListHeights, view: PageSpan): boolean {
    if (heights.drawnHeight === heights.listHeight && this.listAheadBy === 0) return false;
    const scrollTopDue = this.scrollTopDue ?? this.scrollTopInEvent ?? this.scrollTop();
    const offset = middleOf(view) + scrollTopDue - this.scrollTop();
    this.listAheadByDue = listAheadByAfterMove(heights, offset, this.listAheadBy);
    if (this.listAheadByDue === this.listAheadBy) return false;
    this.scrollTopDue = scrollTopDue;
    return true;
  }

  /**
   * Has the next `scrollToHeldRow` scroll by `distance` px, down or, when negative, up.
   * During an event 0 counts too, because the browser may have moved the box. Otherwise
   * it leaves the box alone, which may be scrolled to the cursor before that.
   */
  scrollAfterRender(distance: number): void {
    if (distance === 0 && this.scrollTopInEvent === null) return;
    this.scrollTopDue = (this.scrollTopDue ?? this.scrollTopInEvent ?? this.scrollTop()) + distance;
  }

  /** What is in view once `scrollToHeldRow` has scrolled. */
  inViewAfterRender(): PageSpan {
    const { top, bottom } = this.inView();
    const distance = this.scrollTopDue === null ? 0 : this.scrollTopDue - this.scrollTop();
    return { top: top + distance, bottom: bottom + distance };
  }

  /**
   * Scrolls as `scrollAfterRender` asked, now that the lists have been rendered. They are
   * then rendered again to mount what came into view, also where the outermost list was
   * drawn at another place and the box stands still. They are not asked for their range
   * here, because a list whose layout effect is still to run would answer with its last one.
   *
   * During an event it also scrolls when nothing is due, back to where the box should stand.
   * A list that was just mounted has first made the page shorter and then as tall as before,
   * and the browser moved the box up meanwhile.
   *
   * The browser may round the position. That leads to no further render, because the box
   * then stays where it is.
   */
  scrollToHeldRow(): void {
    // The first list of the commit has scrolled, and what is due since waits for the next render.
    if (!this.isPassCounted) return;
    this.isPassCounted = false;
    const { hasListMoved, scrollTopDue } = this;
    this.hasListMoved = false;
    this.scrollTopDue = null;
    if (scrollTopDue !== null && this.scrollTopInEvent !== null) this.scrollTopInEvent = scrollTopDue;
    const scrollTopBefore = this.scrollTop();
    const distance = (scrollTopDue ?? this.scrollTopInEvent ?? scrollTopBefore) - scrollTopBefore;
    if (distance !== 0) this.scrollBy(distance);
    const hasBoxMoved = distance !== 0 && this.scrollTop() !== scrollTopBefore;
    if (!hasBoxMoved && !hasListMoved) return;
    for (const list of this.lists.values()) list.renderAgain();
  }

  /** Scrolls down by `distance` px or, when it is negative, up. The scroll event that follows mounts the rows there. */
  scrollBy(distance: number): void {
    const box = this.scrollBox();
    // At once, also where the host set `scroll-behavior`.
    this.runGridScroll(() => box.scrollTo({ top: box.scrollTop + distance, behavior: "instant" }));
  }

  /**
   * Runs `scroll`, in which the grid scrolls, or the browser because the grid made the page
   * shorter. The scroll event that follows does not take that for a move of the user.
   */
  runGridScroll(scroll: () => void): void {
    const box = this.scrollBox();
    const movedByUser = box.scrollTop - this.scrollTopSeen;
    scroll();
    this.scrollTopSeen = box.scrollTop - movedByUser;
  }

  /** Has each list choose the row it holds still, and mount its rows in view. */
  readonly mountRowsInView = (): void => {
    const { scrollTop } = this.scrollBox();
    const isDrag = this.isLongMove(scrollTop - this.scrollTopSeen);
    this.scrollTopSeen = scrollTop;
    const list = this.outermostList;
    if (!list) return;
    const place = middleOf(this.inView()) - list.body.getBoundingClientRect().top;
    if (isDrag) {
      const listAheadBy = listAheadByAtPlace(list, place);
      this.scrollListTo({ listAheadBy, scrollTop: scrollTop + listAheadBy });
    } else {
      const listAheadBy = listAheadByAfterMove(list, place + this.listAheadBy, this.listAheadBy);
      this.scrollListTo({ listAheadBy, scrollTop: this.scrollTop() });
    }
  };

  /** How the outermost list is scrolled now, for a caller that comes back to it with `scrollListTo`. */
  listScroll(): ListScroll {
    return { listAheadBy: this.listAheadBy, scrollTop: this.scrollTop() };
  }

  /** Scrolls the outermost list. Each list then chooses the row it holds still, and mounts its rows in view. */
  scrollListTo({ listAheadBy, scrollTop }: ListScroll): void {
    this.scrollListAfterRender(listAheadBy, scrollTop);
    const view = this.inViewAfterRender();
    for (const list of this.lists.values()) list.holdRowIn(view);
    this.mountRowsIn(view);
  }

  /**
   * Has each list hold the row that the cursor is on or under. For a caller that is about
   * to scroll to the cursor: the row held until then may be far from there, and a list
   * that kept it in place would mount and measure row after row on the way.
   */
  holdCursorRow(): void {
    for (const list of this.lists.values()) list.holdCursorRow();
  }

  /**
   * Scrolls with `scrollToCursor`, which puts `cursorElement`, the cursor's row or cell, in
   * view or at an edge of it, and mounts and measures the rows in view at once, without
   * waiting for the scroll event. They may have other heights than was thought, and the
   * cursor's row stays in its place meanwhile. The scroll event that follows holds a row in
   * view again.
   *
   * All of it is done twice, because the page can be too short for the first scroll until
   * its last orders are measured, and their lines open only when they are mounted.
   */
  mountRowsAroundCursor(cursorElement: Element, scrollToCursor: () => void): void {
    for (let time = 0; time < 2; time++) {
      this.drawListAroundCursor(cursorElement);
      this.runGridScroll(scrollToCursor);
      this.holdCursorRow();
      this.scrollListAfterRender(this.listAheadBy, this.scrollTop());
      this.mountRowsIn(this.inViewAfterRender());
    }
  }

  /**
   * Puts the box as far down as `cursorElement` is in the outermost list, when that is too
   * tall and the cursor far away. Without this the box may not reach the element, which
   * can be drawn away from its place, or above the top of a list that is drawn far ahead.
   */
  private drawListAroundCursor(cursorElement: Element): void {
    const list = this.outermostList;
    if (!list) return;
    const { top } = cursorElement.getBoundingClientRect();
    const offset = top - list.body.getBoundingClientRect().top + this.cursorRowAheadBy;
    const distance = top - this.inView().top + this.cursorRowAheadBy - this.listAheadBy;
    const listAheadBy = listAheadByAtOffset(list, offset);
    if (listAheadBy === this.listAheadBy || !this.isLongMove(distance)) return;
    this.scrollListAfterRender(listAheadBy, this.scrollTop() + distance);
    this.holdCursorRow();
    this.mountRowsIn(this.inViewAfterRender());
  }

  private startListening(body: Element): void {
    this.clippingElements = clippingElementsAround(body);
    this.scrollTopSeen = this.scrollBox().scrollTop;
    this.listening = new AbortController();
    const { signal } = this.listening;
    // In the capture phase, because a scroll event of an element does not bubble.
    document.addEventListener("scroll", this.mountRowsInView, { capture: true, passive: true, signal });
    window.addEventListener("resize", this.mountRowsInView, { signal });
    this.resizeObserver = new ResizeObserver((entries) => this.measureResized(new Set(entries.map(targetOf))));
    for (const element of this.clippingElements) this.resizeObserver.observe(element);
  }

  private stopListening(): void {
    this.listening.abort();
    this.resizeObserver?.disconnect();
    if (this.continuation !== null) cancelAnimationFrame(this.continuation);
    this.continuation = null;
  }

  /**
   * Has the next render draw the outermost list `listAheadBy` px ahead and scroll to
   * `scrollTop`. The lists choose anew what they hold, so a scroll still due for another row is not made.
   */
  private scrollListAfterRender(listAheadBy: number, scrollTop: number): void {
    this.listAheadByDue = listAheadBy;
    const isMoved = listAheadBy !== this.listAheadBy || scrollTop !== this.scrollTop();
    this.scrollTopDue = isMoved ? scrollTop : null;
  }

  /**
   * Whether the box moved as far as one pixel of its scrollbar stands for. Of the user's moves
   * only a drag of the scrollbar does. The thumb moves by one pixel of the screen at the least,
   * which is `1 / devicePixelRatio` px of the page: 0.8 px when the user has zoomed to 125 %.
   */
  private isLongMove(distance: number): boolean {
    const { scrollHeight, clientHeight } = this.scrollBox();
    return Math.abs(distance) >= scrollHeight / (clientHeight * window.devicePixelRatio);
  }

  private mountRowsIn(view: PageSpan): void {
    this.renderInPlace(() => {
      if (this.scrollTopDue !== null) this.outermostList?.renderAgain();
      for (const list of this.lists.values()) list.mountRowsIn(view);
    });
  }

  /** Renders what `setState` changes at once, with the box held where it stands now. */
  private renderInPlace(setState: () => void): void {
    this.passCount = 0;
    this.scrollTopInEvent = this.scrollTopDue ?? this.scrollTop();
    this.runGridScroll(() => flushSync(setState));
    this.scrollTopInEvent = null;
  }

  /** A body changes its height for a reason of its own when a cell does, or a level is collapsed. */
  private measureResized(resized: ReadonlySet<Element>): void {
    this.renderInPlace(() => {
      for (const list of this.lists.values()) if (resized.has(list.body)) list.measureRows();
    });
    if (this.clippingElements.some((element) => resized.has(element))) this.mountRowsInView();
  }

  /** The position of the box, as if the outermost list were drawn whole. */
  private scrollTop(): number {
    return this.scrollBox().scrollTop + this.listAheadBy;
  }

  /** The innermost element around the lists that can scroll now, or else the page. One that scrolls only sideways has `overflow-y: auto` too. */
  private scrollBox(): Element {
    const scrolls = (element: Element) =>
      element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY);
    return this.clippingElements.find(scrolls) ?? document.scrollingElement ?? document.documentElement;
  }
}

/** Null in a grid created with `mountedRows: "all"`, where nothing has to be mounted. */
export const RowViewportContext = createContext<RowViewport | null>(null);

/** The `RowViewport` that `NuagridRoot` provides in a grid of "reported". */
export function useRowViewport(): RowViewport {
  const viewport = useContext(RowViewportContext);
  if (viewport === null) throw new Error('useRowViewport must be used inside a grid of mountedRows "reported"');
  return viewport;
}

/** The part of the page in which `element` can be seen when it is scrolled there. */
export function viewAround(element: Element): PageSpan {
  return viewWithin(clippingElementsAround(element));
}

/**
 * The positions that a list should have mounted. `top` and `bottom` are what is in
 * view, in px from the top of the list. It is `mounted` while that reaches five rows'
 * height beyond the view on each side, or to the end of the list, which saves a render in
 * most small scrolls. Otherwise it is the rows in view with ten rows' height on each side.
 * So the rows are renewed before the user comes to the last of them, and a scroll that the
 * browser shows ahead of this code still finds rows there. `to` goes on past the end of
 * the list, so a row that is added there is mounted at once.
 *
 * `areRowsMeasured` says that the `mounted` rows were rendered and measured for this
 * view, and then they need to reach over the view alone. Where they do not, the usual
 * height was too tall a guess. The range then grows, and what is missing is counted in
 * rows without details. `margin` is part of that, so each time at least ten rows are
 * added, or the list ends. The range does not shrink while the held row stays in view,
 * and `positionToHold` and `RowViewport.holdCursorRow` choose a row that does. A view of n
 * rows of the usual height is therefore covered after n / 10 + 1 times at the most, each
 * of which takes a few renders. This is why a scroll needs few renders and is seldom seen
 * to settle. It is not what keeps them from going on without end: `RowViewport.requestPass`
 * does that.
 */
export function rangeToMount(
  heights: RowHeights,
  sequence: RowSequence,
  { top, bottom }: PageSpan,
  mounted: MountedRange | null,
  areRowsMeasured = false,
): MountedRange {
  const margin = ROWS_BEYOND_VIEW * heights.usualRowHeight();
  const lastPosition = Math.max(0, ListedRows.count(sequence) - 1);
  if (bottom + margin <= 0 || top - margin > heights.listHeight(sequence)) {
    const rows = heights.isMeasured() ? NO_ROWS : FIRST_ROW;
    return mounted?.to === rows.to ? mounted : rows;
  }
  const beyondView = areRowsMeasured ? 0 : margin / 2;
  const firstNeeded = Math.min(heights.positionAt(sequence, top - beyondView), lastPosition);
  const lastNeeded = Math.min(heights.positionAt(sequence, bottom + beyondView), lastPosition);
  if (mounted && mounted.from <= firstNeeded && lastNeeded < mounted.to) return mounted;
  if (!areRowsMeasured || !mounted || mounted.from > lastNeeded || mounted.to <= firstNeeded) {
    return {
      from: Math.min(heights.positionAt(sequence, top - margin), lastPosition),
      to: heights.positionAt(sequence, bottom + margin) + 1,
    };
  }
  const mountedTop = heights.offsetOf(sequence, mounted.from);
  const mountedBottom = heights.offsetOf(sequence, mounted.to);
  const rowCountIn = (distance: number) => Math.ceil((distance + margin) / heights.usualRowHeight());
  return {
    from: top < mountedTop ? Math.max(0, mounted.from - rowCountIn(mountedTop - top)) : mounted.from,
    to: bottom > mountedBottom ? mounted.to + rowCountIn(bottom - mountedBottom) : mounted.to,
  };
}

/**
 * The position whose offset is to stay where it is in the view when heights change, or
 * null when the list has none. `mountedBefore` were mounted before the scroll that led here,
 * and is null in a list that has not mounted any rows yet. That list holds none: the user
 * has seen none of its rows, and what is in view of it is a guess. Correcting that guess
 * could scroll so far that the list is unmounted, and then all begins again.
 *
 * It is the first row in view that was mounted before. When the user scrolls up, the
 * rows that come in above it may be taller than was thought, and then grow upwards.
 * Without such a row, as after a jump, it is, where the top of the view runs through the list, the end of
 * the list if that is in view, since the user may have seen what follows, and else the
 * first row in view.
 */
export function positionToHold(
  heights: RowHeights,
  sequence: RowSequence,
  { top, bottom }: PageSpan,
  mountedBefore: MountedRange | null,
): number | null {
  if (mountedBefore === null || bottom <= 0 || top >= heights.listHeight(sequence)) return null;
  const firstInView = heights.positionAt(sequence, top);
  const firstOfBoth = Math.max(firstInView, mountedBefore.from);
  if (firstOfBoth <= heights.positionAt(sequence, bottom) && firstOfBoth < mountedBefore.to) return firstOfBoth;
  if (top < 0) return null;
  // A box at its end can stand a fraction of a pixel short of it.
  return heights.listHeight(sequence) <= bottom + 1 ? ListedRows.count(sequence) : firstInView;
}

const ROWS_BEYOND_VIEW = 10;
/**
 * See `RowViewport.requestPass`. The most that was seen is 9, over the generated lists of
 * `rows-in-view.fc.test.ts`. React stops with an error after 50, and counts among them the
 * renders of a host that also renders again in its layout effects.
 */
const MOST_PASSES = 25;
const NO_ROWS: MountedRange = { from: 0, to: 0 };
const FIRST_ROW: MountedRange = { from: 0, to: 1 };

const middleOf = ({ top, bottom }: PageSpan): number => (top + bottom) / 2;
const targetOf = ({ target }: ResizeObserverEntry): Element => target;

/** The window, cut by each of `clippingElements`. */
function viewWithin(clippingElements: readonly Element[]): PageSpan {
  let top = 0;
  let bottom = window.innerHeight;
  for (const element of clippingElements) {
    const box = element.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return { top, bottom: Math.max(top, bottom) };
}

/** Without the root element, whose overflow is the window's, and without `body` while the root element sets none, because the window then takes that of `body`. */
function clippingElementsAround(element: Element): readonly Element[] {
  const clipping: Element[] = [];
  const page = document.documentElement;
  const outside = getComputedStyle(page).overflowY === "visible" ? document.body : page;
  for (let around = element.parentElement; around && around !== outside; around = around.parentElement) {
    if (getComputedStyle(around).overflowY !== "visible") clipping.push(around);
  }
  return clipping;
}
