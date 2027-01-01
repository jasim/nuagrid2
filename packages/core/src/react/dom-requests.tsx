// Executes DOM notices emitted by the core (`focusCursor`, `focusCellEditor`,
// `returnFocusToGrid`, `reveal`) and tracks renderer-only keyboard focus state.
// `focusPager` is for the host's pager, and the grid only keeps focus on the
// cursor when no pager took it.
//
// While the user navigates by keyboard, DOM focus stays on the cursor's cell
// (or row, for a whole-row cursor), or in the editor open in that cell. The grid's tab stop is its outer container:
// Tab from outside the grid lands on the outer container, and Escape moves
// focus from the cursor back to it. Because the mounted DOM element and its
// focus state are DOM facts rather than domain state, the renderer tracks them
// in one `CursorFocus` object per grid instead of storing them in `GridState`.
// Whether the outer container itself is focused is read directly from
// `document.activeElement`.
//
// How focus tracking works:
// - `setCursorElement` is passed as the `ref` callback on the active cursor
//   cell or row only. React calls it with `null` before unmounting or replacing
//   the element, and with the new element after commit, so a `focusout` event
//   on an unmounting cursor cell no longer matches `focus.element`.
// - The outer container's `onFocus`/`onBlur` handlers maintain `hasFocus` via
//   `recordFocusArrived` and `recordFocusLeft`. Focus in the cell's editor, or in
//   a list of that editor drawn elsewhere, counts as focus on the cell.
// - Focus that leaves the editor for anything else on the page saves the edit
//   (`commitEditLeftByFocus`). That commit asks for no focus on the cursor: the
//   user has just put focus elsewhere.
// - If a new cursor element mounts while `hasFocus` is true, `setCursorElement`
//   moves DOM focus to it synchronously. Focus therefore follows automatic
//   cursor relocations (for example, when a row is removed or collapsed), but
//   stays put if focus was outside the cursor (for example, on a host button or
//   on the outer container).
// - Every cell has `tabIndex={-1}`, so browser actions such as right-clicking a
//   non-cursor cell can focus it directly. `recordFocusArrived` redirects that
//   focus to the outer container so keyboard navigation can resume cleanly.
// - If the cursor moves to `"none"`, there is no new element to take its focus,
//   and `hasFocus` can remain true because no element is attached to receive
//   `focusout`. The `returnFocusToGrid` request then moves focus to the outer
//   container.
// - Either one claims focus only if `document.activeElement` is still inside
//   the grid or fell back to `document.body`; if focus moved elsewhere on the
//   page, `hasFocus` is cleared instead.
// - A button the grid itself renders (a level's Retry, a row's expand chevron)
//   has `returnFocusToGridOnRemoval` as its `ref`. If React removes the button
//   while it has focus, for whatever reason, focus moves to the outer
//   container. A control the host renders has no such `ref`: where its focus
//   goes is the host's to say.
//
// `DomRequests` subscribes to `runtime.onDomNotice` and flushes queued notices
// in `useLayoutEffect` after the corresponding React commit. Each notice also
// increments local state so requests that do not change grid state (such as
// clicking the cell the cursor is already on) still run. `<DomRequests>` is
// rendered as the outer container's last child so React attaches any new cursor
// element ref before the layout effect runs.

import { createContext, useContext, useLayoutEffect, useState, type RefObject } from "react";
import type { ColId, RowId } from "../core/shared";
import type { DomRequest } from "../core/transition";
import { topics } from "../selectors";
import {
  findCellEditorElement,
  findGridCellElement,
  findGridRowElement,
  isCellOfGrid,
  isElementAt,
  isInCellEditor,
  outermostBoxOf,
  rootHeaderHeightOf,
} from "./internal/dom-targets";
import { RowViewportContext, type RowViewport } from "./internal/row-viewport";
import { useGridRuntime, type ReactGridRuntime } from "./grid-runtime";

/** DOM focus tracking for the cursor's mounted element. One instance per grid. */
export type CursorFocus = {
  /** The cursor's mounted cell element, or row element for a whole-row cursor. */
  element: HTMLElement | null;
  /** Whether keyboard focus is currently on `element` or in the editor open in it. */
  hasFocus: boolean;
  /** The requests of the core that `DomRequests` runs after the next render. */
  readonly waiting: DomRequest[];
  /** React `ref` callback for the cursor's cell or row: tracks `element` and transfers focus when the previous cursor element had focus. */
  readonly setCursorElement: (element: HTMLElement | null) => void;
};

/** Creates an empty `CursorFocus` with no attached element and no focus. */
export function createCursorFocus(): CursorFocus {
  const focus: CursorFocus = {
    element: null,
    hasFocus: false,
    waiting: [],
    setCursorElement(element) {
      focus.element = element;
      if (!element || !focus.hasFocus) return;
      // Also when it is in the editor open in the cell, which had it first: in development, StrictMode
      // attaches the ref of a new row's cell a second time, and taking the focus then would end the edit.
      if (element.contains(element.ownerDocument.activeElement)) return;
      takeOldCursorsFocus(focus, element);
    },
  };
  return focus;
}

/**
 * Focuses `element`, the cursor's new element or the outermost box, in place of
 * the cursor's old element, which had focus. `element` is the cursor's own cell
 * when the editor open in it had focus and closed. Focus that has since gone out
 * of the grid stays where it is.
 */
function takeOldCursorsFocus(focus: CursorFocus, element: HTMLElement): void {
  const { activeElement, body } = element.ownerDocument;
  const isWhereOldElementLeftIt =
    activeElement === null || activeElement === body || outermostBoxOf(activeElement) === outermostBoxOf(element);
  if (isWhereOldElementLeftIt) element.focus({ preventScroll: true });
  else focus.hasFocus = false;
}

/**
 * React `ref` callback for a focusable control the grid itself renders. If the
 * control has focus when React removes it, the grid's outermost box takes
 * focus, which would otherwise fall to `document.body`.
 *
 * React runs a ref's cleanup before it takes the element out of the document,
 * so `document.activeElement` still says whether the control has focus, and no
 * record of it is kept. Focus the user or the host has moved elsewhere is
 * therefore never taken. Focus moves before layout effects run, so an element
 * that asks for focus in the same commit (`autoFocus`, `focusCursor`) gets it.
 *
 * In development, StrictMode also runs the cleanup when a row moves, so a
 * focused button that stays gives focus to the box. A production build does not.
 */
export function returnFocusToGridOnRemoval(control: HTMLElement | null): (() => void) | undefined {
  if (!control) return undefined;
  return () => {
    if (control.ownerDocument.activeElement === control) outermostBoxOf(control)?.focus({ preventScroll: true });
  };
}

export const CursorFocusContext = createContext<CursorFocus | null>(null);

/** The grid's `CursorFocus`, which its outermost level provides. */
export function useCursorFocus(): CursorFocus {
  const focus = useContext(CursorFocusContext);
  if (focus === null) throw new Error("useCursorFocus must be used inside a grid's outermost level");
  return focus;
}

/**
 * Updates `focus.hasFocus` when focus moves to `target` inside `box`. If a
 * non-cursor cell receives focus (for example, from a right click), redirects
 * focus to `box`.
 */
export function recordFocusArrived(focus: CursorFocus, box: HTMLElement, target: EventTarget | null): void {
  focus.hasFocus = isOnCursor(focus, target);
  if (!focus.hasFocus && isCellOfGrid(target, box)) box.focus({ preventScroll: true });
}

/** Clears `focus.hasFocus` when focus leaves the cursor's element or its editor. */
export function recordFocusLeft(focus: CursorFocus, target: EventTarget | null): void {
  if (isOnCursor(focus, target)) focus.hasFocus = false;
}

function isOnCursor(focus: CursorFocus, target: EventTarget | null): boolean {
  return target !== null && (target === focus.element || isInCellEditor(target));
}

/**
 * Saves the open edit when focus goes from its editor to anything else on the
 * page. Focus that goes into the editor's own list has not left it, nor has
 * focus the document lost to another window. Text that cannot be parsed is not
 * saved, and its editor stays open.
 */
export function commitEditLeftByFocus(
  runtime: ReactGridRuntime,
  focus: CursorFocus,
  { target, relatedTarget }: { readonly target: EventTarget; readonly relatedTarget: EventTarget | null },
): void {
  if (!isInCellEditor(target) || isInCellEditor(relatedTarget)) return;
  if (!(target as Element).ownerDocument.hasFocus()) return;
  const editId = openEditIdOf(runtime);
  if (editId === undefined) return;
  // A command that ends the edit asks for focus on the cursor, which would take
  // it back from where the user has just put it.
  const waitingCount = focus.waiting.length;
  runtime.commitEdit(editId);
  focus.waiting.length = waitingCount;
}

/** The id of the edit open on the cursor's cell, if there is one. */
export function openEditIdOf(runtime: ReactGridRuntime): number | undefined {
  const cursor = runtime.read(topics.cursor());
  return cursor.at === "cell" ? runtime.read(topics.cell(cursor.rowId, cursor.colId))?.edit?.editId : undefined;
}

/**
 * Subscribes to the grid's `dom` notices and executes each request in a layout
 * effect after the corresponding render commits. Renders nothing. `box` is the
 * grid's outermost box.
 */
export function DomRequests({ box }: { readonly box: RefObject<HTMLDivElement | null> }) {
  const runtime = useGridRuntime();
  const focus = useCursorFocus();
  const rowViewport = useContext(RowViewportContext);
  const [receivedCount, setReceivedCount] = useState(0);

  // A layout effect, so the listener is in place before a host's own layout
  // effect, which runs after this child's, moves the cursor: the shell keeps no
  // `dom` notice for a listener that comes later.
  useLayoutEffect(
    () =>
      runtime.onDomNotice(({ request }) => {
        focus.waiting.push(request);
        setReceivedCount((count) => count + 1);
      }),
    [runtime, focus],
  );

  useLayoutEffect(() => {
    for (const request of focus.waiting.splice(0)) {
      switch (request.kind) {
        case "focusCursor":
          focusCursorElement(focus);
          break;
        case "focusCellEditor":
          focusCellEditor(focus);
          break;
        case "returnFocusToGrid":
          // With an element, the cursor was placed again before React drew, and that element has the focus.
          if (box.current && !focus.element && focus.hasFocus) takeOldCursorsFocus(focus, box.current);
          break;
        case "reveal":
          revealCursor(focus, box.current, rowViewport, request.rowId, request.colId);
          break;
        case "focusPager":
          // If no pager took focus, the editor that Enter closed must not take it away with it.
          if (focus.element && focus.hasFocus) takeOldCursorsFocus(focus, focus.element);
          break;
      }
    }
  }, [receivedCount, focus, box, rowViewport]);

  return null;
}

/** Gives keyboard focus to the cursor's element if it is mounted and not already focused. */
export function focusCursorElement(focus: CursorFocus): void {
  const { element } = focus;
  if (element && element.ownerDocument.activeElement !== element) element.focus({ preventScroll: true });
}

const FOCUSABLE_SELECTOR = "input, textarea, select, button, [contenteditable], [tabindex]";

/** Gives keyboard focus to the editor open in the cursor's cell: to its first control, unless one already has it. */
export function focusCellEditor(focus: CursorFocus): void {
  const editor = focus.element && findCellEditorElement(focus.element);
  if (!editor || editor.contains(editor.ownerDocument.activeElement)) return;
  (editor.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? editor).focus({ preventScroll: true });
}

/** Moves keyboard focus from `box` back to the cursor's element and scrolls it into view. */
export function returnFocusToCursor(focus: CursorFocus, box: HTMLElement, rowViewport: RowViewport | null): void {
  focusCursorElement(focus);
  if (focus.element) bringIntoView(box, focus.element, rowViewport);
}

/**
 * Scrolls the cell at `(rowId, colId)` (or the row `rowId` when `colId` is null)
 * into view, using `focus.element` when it still matches or querying `box` otherwise.
 */
function revealCursor(
  focus: CursorFocus,
  box: HTMLElement | null,
  rowViewport: RowViewport | null,
  rowId: RowId,
  colId: ColId | null,
): void {
  if (!box) return;
  const element =
    focus.element && isElementAt(focus.element, rowId, colId)
      ? focus.element
      : colId === null
        ? findGridRowElement(box, rowId)
        : findGridCellElement(box, { rowId, colId });
  if (element) bringIntoView(box, element, rowViewport);
}

/**
 * Scrolls to `element`, the cursor's cell or row. In a grid that mounts only the rows in
 * view, that waits for a microtask, which is still before the page is painted. By then
 * the lists have stored the heights of this commit and scrolled to hold their rows, which
 * would otherwise undo the scroll to the cursor. React can also render again by then.
 *
 * Far out of view the rows around `element` are not mounted, so its place there is an
 * estimate. The grid first goes to that place and mounts and measures the rows there.
 */
function bringIntoView(box: HTMLElement, element: HTMLElement, rowViewport: RowViewport | null): void {
  if (rowViewport === null) {
    scrollIntoViewBelowHeader(box, element);
    return;
  }
  rowViewport.holdCursorRow();
  queueMicrotask(() => {
    if (rowViewport.isFarFromView(element)) {
      rowViewport.mountRowsAroundCursor(element, () =>
        scrollIntoViewBelowHeader(box, element, { block: "start", behavior: "instant" }),
      );
    }
    rowViewport.runGridScroll(() => scrollIntoViewBelowHeader(box, element));
  });
}

/**
 * Scrolls `element` (a cell or row inside `box`) into view below the sticky
 * root header. Measures the header height here and sets
 * `--nua-grid-sticky-header-height` (read by `scroll-margin-top` in
 * `grid.module.css`) so no ResizeObserver is needed.
 *
 * If the root header is not sticky (for example, inside a container that
 * scrolls horizontally only), the extra top margin simply leaves the scrolled
 * element one header-height below the top edge, still fully visible.
 */
function scrollIntoViewBelowHeader(box: HTMLElement, element: HTMLElement, options?: ScrollIntoViewOptions): void {
  box.style.setProperty("--nua-grid-sticky-header-height", `${rootHeaderHeightOf(box)}px`);
  element.scrollIntoView({ block: "nearest", inline: "nearest", ...options });
}
