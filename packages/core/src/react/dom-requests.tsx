// How the renderer carries out the core's `dom` notices, and what it alone
// knows of keyboard focus.
//
// The cursor's cell is the grid's one tab stop, and keyboard focus sits on it
// (its row's, for a cursor on the whole row). Which element that is, and
// whether it has focus, are facts of the DOM, so the renderer keeps them, in
// one `CursorFocus` per grid, and the state never does:
//
// - `holdElement` is the `ref` of the cursor's cell or row, and of no other.
//   React lets go of the old element before it removes or changes it, and
//   holds the new one after it has drawn it, so the browser's focusout for a
//   cursor cell that is removed is not for the cursor's element any more.
// - The outermost box's one focusin/focusout pair keeps `hasFocus`:
//   `focusArrived` and `focusLeft`.
// - A cell that becomes the cursor's takes focus as it is held, when
//   `hasFocus` says the old one had it. So focus follows the cursor that the
//   code removing or hiding its row moved, and stays where it is otherwise: on
//   a host's button that collapsed the row, for one.
// - `hasFocus` can outlive the element it was about: once the cursor goes to
//   none, no element is held, and a focusout is for no cursor element. So a
//   new cursor element follows only where focus can still be the old cell's:
//   on the old cell or elsewhere in the grid, or dropped to the body with a
//   removed cell. Focus anywhere else went to the host's page meanwhile, and
//   `hasFocus` is cleared instead. This is decided as the element is held:
//   React gives no call at the end of a commit, and a deferred check would
//   make the rule rest on a timer.
//
// `DomRequests` takes the grid's `dom` notices from `runtime.onDomRequest`
// and carries them out after the render that comes with them, in a layout
// effect. Each request also renders it, so a request with no change behind it
// (a press on the cursor's own cell) is carried out too. It is the outermost
// box's last child, so that in the commit that draws a new cursor cell, React
// has held the cell before the effect asks for it.

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DomRequest } from "../core/transition";
import { cellCoordOf, elementIsAt, findGridCellElement, findGridRowElement, outermostBoxOf } from "./internal/dom-targets";
import { useGridRuntime, type ReactGridRuntime } from "./grid-runtime";

/** What the renderer knows of the cursor's element. One per grid. */
export type CursorFocus = {
  /** The cursor's cell, or its row for a cursor on the whole row, while it is mounted. */
  element: HTMLElement | null;
  /** Keyboard focus is on `element`. */
  hasFocus: boolean;
  /** The `ref` of the cursor's cell or row: holds its element, and focuses a new one when the old one had focus. */
  readonly holdElement: (element: HTMLElement | null) => void;
};

/** No element held, and no focus. */
export function createCursorFocus(): CursorFocus {
  const focus: CursorFocus = {
    element: null,
    hasFocus: false,
    holdElement(element) {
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
 * Focus arrived on `target`, inside the outermost box. On the cursor's
 * element, `hasFocus` says so. On another cell, which can only be the tab
 * stop while there is no cursor, it places the cursor there with `press`.
 */
export function focusArrived(runtime: ReactGridRuntime, focus: CursorFocus, target: EventTarget | null): void {
  focus.hasFocus = target !== null && target === focus.element;
  if (focus.hasFocus) return;
  const coord = cellCoordOf(target);
  if (coord) focus.hasFocus = runtime.dispatch({ do: "press", at: coord }).ok;
}

/** Focus left `target`, inside the outermost box. Only the cursor's element leaving it clears `hasFocus`. */
export function focusLeft(focus: CursorFocus, target: EventTarget | null): void {
  if (target !== null && target === focus.element) focus.hasFocus = false;
}

/**
 * Takes the grid's `dom` notices, and carries each out after the render that
 * comes with it. Draws nothing. `box` is the grid's outermost box.
 */
export function DomRequests({ box }: { readonly box: RefObject<HTMLDivElement | null> }) {
  const runtime = useGridRuntime();
  const focus = useCursorFocus();
  const waiting = useRef<DomRequest[]>([]);
  const [receivedCount, setReceivedCount] = useState(0);

  useEffect(
    () =>
      runtime.onDomRequest(({ request }) => {
        waiting.current.push(request);
        setReceivedCount((count) => count + 1);
      }),
    [runtime],
  );

  useLayoutEffect(() => {
    for (const request of waiting.current.splice(0)) carryOut(request, focus, box.current);
  }, [receivedCount, focus, box]);

  return null;
}

function carryOut(request: DomRequest, focus: CursorFocus, box: HTMLElement | null): void {
  switch (request.kind) {
    case "focusCursor": {
      const { element } = focus;
      if (element && element.ownerDocument.activeElement !== element) element.focus({ preventScroll: true });
      return;
    }
    case "reveal": {
      const { rowId, colId } = request;
      // The cursor's element, unless the cursor has moved on since.
      const element =
        focus.element && elementIsAt(focus.element, rowId, colId)
          ? focus.element
          : box && (colId === null ? findGridRowElement(box, rowId) : findGridCellElement(box, { rowId, colId }));
      element?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
  }
}
