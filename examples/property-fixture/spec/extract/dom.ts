// How the specs find and name the parts of the drawn grid.

export const BOX = '[data-testid="grid"]';
export const CELL = '[data-grid-part="cell"]';
export const ROW = '[data-grid-part="row"]';
export const RETRY = '[data-grid-part="level-status-retry"]';
export const LEVEL = "[data-grid-level]";

/** Returns the order row key for an order row or anything in its detail lines. */
export function orderKeyOf(element: Element): string {
  const lines = element.closest('[data-grid-part="details-level"]');
  const order = lines ? lines.previousElementSibling : element.closest(ROW);
  return order?.getAttribute("data-row-key") ?? "";
}

/** The level `element` is in, as the page's store names it: "orders", or "lines of 1001". */
export function levelLabelOf(element: Element): string {
  const name = element.closest(LEVEL)?.getAttribute("data-grid-level") ?? "";
  return name === "lines" ? `lines of ${orderKeyOf(element)}` : name;
}

/** Whether the page has a grid, by the button that unmounts it. */
export const isGridMounted = (document: Document) =>
  document.querySelector('[data-testid="mount-toggle"]')?.getAttribute("aria-pressed") === "true";
