// How the renderer carries out the core's `dom` notices, and what it alone
// knows of keyboard focus.
//
// While the user moves by key, keyboard focus sits on the cursor's cell (its
// row, for a cursor on the whole row). The grid's tab stop is its outermost
// box: Tab from the page arrives there, and Escape goes back there. Which
// element is the cursor's, and whether it has focus, are facts of the DOM, so
// the renderer keeps them, in one `CursorFocus` per grid, and the state never
// does. That focus is on the box is `document.activeElement`'s, and kept nowhere.
//
// - `setCursorElement` is the `ref` callback of the cursor's cell or row, and
//   of no other element. React calls it with `null` before unmounting or
//   replacing the old element, and with the new element after committing it, so
//   a browser `focusout` on an unmounting cursor cell no longer matches `element`.
// - The outermost box's one focusin/focusout pair maintains `hasFocus` via
//   `recordFocusArrived` and `recordFocusLeft`.
// - When a new cursor element mounts while `hasFocus` is true, it takes focus
//   synchronously inside `setCursorElement`. Focus therefore follows automatic
//   cursor relocations (when a row is removed or collapsed), but stays where it
//   is if focus was elsewhere (for example, on a host button that collapsed the
//   row, or on the outermost box).
// - Focus inside the grid is on the cursor's cell or row, the outermost box, a
//   Retry button, or a control a host draws in a cell. Every cell can take
//   focus, so the browser gives it to one the cursor is not on, for example
//   under a right click; `recordFocusArrived` hands that focus to the box,
//   from where a key that moves the cursor goes back to it.
// - `hasFocus` can outlive the previous element if the cursor moved to `"none"`
//   (no element is attached, so `focusout` does not clear it). When a new cursor
//   element mounts, it only takes focus if focus is still within the grid or
//   dropped to `document.body` (from a removed cell); if focus moved elsewhere
//   on the page, `hasFocus` is cleared instead.
//
// `DomRequests` subscribes to `runtime.onDomNotice` and runs each request in a
// layout effect after the accompanying React commit. Each notice also triggers
// a re-render of `DomRequests` so requests without a state change (such as
// pressing the cursor's own cell) still run. It is mounted as the outermost
// box's last child so React attaches any new cursor element ref before the
// layout effect runs.

import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ColId, RowId } from "../core/shared";
import type { DomRequest } from "../core/transition";
import { findGridCellElement, findGridRowElement, findRootHeaderElement, isCellOfGrid, isElementAt, outermostBoxOf } from "./internal/dom-targets";
import { useGridRuntime } from "./grid-runtime";

/** DOM focus tracking for the cursor's mounted element. One instance per grid. */
export type CursorFocus = {
  /** The cursor's mounted cell element, or row element for a whole-row cursor. */
  element: HTMLElement | null;
  /** Whether keyboard focus is currently on `element`. */
  hasFocus: boolean;
  /** React `ref` callback for the cursor's cell or row: tracks `element` and transfers focus when the previous cursor element had focus. */
  readonly setCursorElement: (element: HTMLElement | null) => void;
};

/** Creates an empty `CursorFocus` with no attached element and no focus. */
export function createCursorFocus(): CursorFocus {
  const focus: CursorFocus = {
    element: null,
    hasFocus: false,
    setCursorElement(element) {
      focus.element = element;
      if (!element || !focus.hasFocus) return;
      const { activeElement, body } = element.ownerDocument;
      if (activeElement === element) return;
      const isOldCursorsFocus =
        activeElement === null || activeElement === body || outermostBoxOf(activeElement) === outermostBoxOf(element);
      if (isOldCursorsFocus) element.focus({ preventScroll: true });
      else focus.hasFocus = false;
    },
  };
  return focus;
}

export const CursorFocusContext = createContext<CursorFocus | null>(null);

/** The grid's `CursorFocus`, which its outermost level provides. */
export function useCursorFocus(): CursorFocus {
  const focus = useContext(CursorFocusContext);
  if (focus === null) throw new Error("useCursorFocus must be used inside a grid's outermost level");
  return focus;
}

/**
 * Updates `focus.hasFocus` when focus arrives on `target` inside the grid's
 * outermost box, `box`. Focus on a cell the cursor is not on goes to `box`.
 */
export function recordFocusArrived(focus: CursorFocus, box: HTMLElement, target: EventTarget | null): void {
  focus.hasFocus = target !== null && target === focus.element;
  if (!focus.hasFocus && isCellOfGrid(target, box)) box.focus({ preventScroll: true });
}

/** Clears `focus.hasFocus` when focus leaves the cursor's element. */
export function recordFocusLeft(focus: CursorFocus, target: EventTarget | null): void {
  if (target !== null && target === focus.element) focus.hasFocus = false;
}

/**
 * Subscribes to the grid's `dom` notices and executes each request in a layout
 * effect after the corresponding render commits. Renders nothing. `box` is the
 * grid's outermost box.
 */
export function DomRequests({ box }: { readonly box: RefObject<HTMLDivElement | null> }) {
  const runtime = useGridRuntime();
  const focus = useCursorFocus();
  const waiting = useRef<DomRequest[]>([]);
  const [receivedCount, setReceivedCount] = useState(0);

  // A layout effect, so the listener is in place before a host's own layout
  // effect, which runs after this child's, moves the cursor: the shell keeps no
  // `dom` notice for a listener that comes later.
  useLayoutEffect(
    () =>
      runtime.onDomNotice(({ request }) => {
        waiting.current.push(request);
        setReceivedCount((count) => count + 1);
      }),
    [runtime],
  );

  useLayoutEffect(() => {
    for (const request of waiting.current.splice(0)) {
      switch (request.kind) {
        case "focusCursor":
          focusCursorElement(focus);
          break;
        case "reveal":
          revealCursor(focus, box.current, request.rowId, request.colId);
          break;
      }
    }
  }, [receivedCount, focus, box]);

  return null;
}

/** Gives keyboard focus to the cursor's element if it is mounted and not already focused. */
function focusCursorElement(focus: CursorFocus): void {
  const { element } = focus;
  if (element && element.ownerDocument.activeElement !== element) element.focus({ preventScroll: true });
}

/** Gives keyboard focus back to the cursor's element from `box`, and scrolls it into view. */
export function returnFocusToCursor(focus: CursorFocus, box: HTMLElement): void {
  focusCursorElement(focus);
  if (focus.element) scrollIntoViewBelowHeader(box, focus.element);
}

/**
 * Scrolls the cell at `(rowId, colId)` (or the row `rowId` when `colId` is null)
 * into view, using `focus.element` when it still matches or querying `box` otherwise.
 */
function revealCursor(focus: CursorFocus, box: HTMLElement | null, rowId: RowId, colId: ColId | null): void {
  if (!box) return;
  const element =
    focus.element && isElementAt(focus.element, rowId, colId)
      ? focus.element
      : colId === null
        ? findGridRowElement(box, rowId)
        : findGridCellElement(box, { rowId, colId });
  if (element) scrollIntoViewBelowHeader(box, element);
}

/**
 * Scrolls `element`, a cell or row in the outermost box `box`, into view, clear
 * of the root level's header, which sticks over the rows. The rows and cells
 * keep that much room above them by `--nua-grid-sticky-header-height`
 * (`grid.module.css`). It is measured here, at the one place that reads it, so
 * no observer has to follow the header's size.
 *
 * Where the header scrolls away with the rows, as in a wrapper that scrolls
 * sideways alone, the room is kept all the same: the element then stops a
 * header's height below the top edge, in full view.
 */
function scrollIntoViewBelowHeader(box: HTMLElement, element: HTMLElement): void {
  const headerHeight = findRootHeaderElement(box)?.getBoundingClientRect().height ?? 0;
  box.style.setProperty("--nua-grid-sticky-header-height", `${headerHeight}px`);
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
}
