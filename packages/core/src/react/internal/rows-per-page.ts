// Computes the Page Down / Page Up step size (how many rows of the current
// row's height fit inside the visible scroll viewport).

const ROW_SELECTOR = '[data-grid-part="row"]';

/**
 * Returns the number of rows that fit in the vertical scroll container around
 * `cursorElement` (minimum 1). Returns 1 if there is no cursor element or the
 * row has zero height. Forces a layout read (which is fine because cursor moves
 * also read layout to scroll into view).
 */
export function pageRowCountAt(cursorElement: Element | null): number {
  const row = cursorElement?.closest(ROW_SELECTOR);
  const rowHeight = row?.getBoundingClientRect().height ?? 0;
  if (!row || rowHeight === 0) return 1;
  return Math.max(1, Math.floor(viewportHeightAround(row) / rowHeight));
}

/**
 * Returns the client height of the nearest ancestor of `element` that scrolls
 * vertically (either the grid's own scroll container or a host wrapper), or
 * falls back to the window viewport height. Checks `scrollHeight > clientHeight`
 * because a horizontally-only scrollable container also computes `overflow-y: auto`.
 */
function viewportHeightAround(element: Element): number {
  const { body, defaultView, documentElement } = element.ownerDocument;
  for (let box = element.parentElement; box && box !== body; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if ((overflowY === "auto" || overflowY === "scroll") && box.scrollHeight > box.clientHeight)
      return box.clientHeight;
  }
  return defaultView?.innerHeight ?? documentElement.clientHeight;
}
