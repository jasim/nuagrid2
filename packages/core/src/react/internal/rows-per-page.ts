// How far Page Down and Page Up go: how many rows like the cursor's fit in what
// the user sees of the grid.

const ROW_SELECTOR = '[data-grid-part="row"]';

/**
 * The height of the box that scrolls the rows over the height of the row
 * `cursorElement` is or is in, at least 1. Also 1 with no cursor, when no key
 * reads it. Reads layout; a cursor move does too, to scroll its cell into view.
 */
export function rowsPerPageAt(cursorElement: Element | null): number {
  const row = cursorElement?.closest(ROW_SELECTOR);
  const rowHeight = row?.getBoundingClientRect().height ?? 0;
  if (!row || rowHeight === 0) return 1;
  return Math.max(1, Math.floor(viewportHeightAround(row) / rowHeight));
}

/**
 * The height of the nearest box around `element` that scrolls up and down, the
 * grid's own or a host's, else of the window. A box that scrolls only sideways
 * has a computed `overflow-y` of "auto" too, so its content must also be taller.
 */
function viewportHeightAround(element: Element): number {
  const { body, defaultView, documentElement } = element.ownerDocument;
  for (let box = element.parentElement; box && box !== body; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if ((overflowY === "auto" || overflowY === "scroll") && box.scrollHeight > box.clientHeight) return box.clientHeight;
  }
  return defaultView?.innerHeight ?? documentElement.clientHeight;
}
