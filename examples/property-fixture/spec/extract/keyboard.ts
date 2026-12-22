// Bombadil state extractor for keyboard navigation tests. Inspects only the
// rendered DOM (never the grid runtime) to report cursor placement, DOM focus,
// tab stops, and clickable targets.
import { extract, type State } from "@antithesishq/bombadil/browser";

/** Visible clickable element coordinates and its `testId` for trace logging. */
export type ClickTarget = { testId: string; x: number; y: number };

export type KeyboardDigest = {
  /**
   * Where DOM focus currently sits: `"cursor"` (the cursor's cell or row),
   * `"box"` (the grid's outer container), `"retry"` (a level Retry button),
   * `"elsewhereInGrid"` (another element inside the grid), or `"outside"`.
   */
  focus: "cursor" | "box" | "retry" | "elsewhereInGrid" | "outside";
  /** Classification of every element with `tabindex="0"` in the grid (including the outer container). */
  tabStops: ("box" | "retry" | "other")[];
  /** Active cursor cell (`orderKey` is the row's own order key, or its parent order's key for line items). */
  cursor: { level: string; orderKey: string; rowKey: string; colId: string } | null;
  /** Row keys of orders whose detail lines are currently rendered. */
  expandedOrders: string[];
  cells: ClickTarget[];
  chevrons: ClickTarget[];
  buttons: ClickTarget[];
};

const BOX = '[data-testid="grid"]';
const CELL = '[data-grid-part="cell"]';
const ROW = '[data-grid-part="row"]';
const RETRY = '[data-grid-part="level-status-retry"]';

const NOTHING: KeyboardDigest = { focus: "outside", tabStops: [], cursor: null, expandedOrders: [], cells: [], chevrons: [], buttons: [] };

/** Returns the order row key for an order row or any of its nested line rows. */
function orderKeyOf(row: Element): string {
  const lines = row.closest('[data-grid-part="child-level"]');
  const order = lines ? lines.previousElementSibling : row;
  return order?.getAttribute("data-row-key") ?? "";
}

export const keyboard = extract((state: State): KeyboardDigest => {
  const { document, window } = state;
  const box = document.querySelector(BOX);
  if (!box) return NOTHING;

  const kindOf = (element: Element) => (element === box ? "box" : element.matches(RETRY) ? "retry" : "other");
  const cursor = box.querySelector('[data-cursor="true"]');
  const active = document.activeElement;
  const focused = active && box.contains(active) ? kindOf(active) : null;
  const cursorRow = cursor?.closest(ROW);

  const targetOf = (element: Element, testId: string): ClickTarget[] => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const x = Math.round(left + width / 2);
    const y = Math.round(top + height / 2);
    const isInView = x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight;
    const hit = isInView ? document.elementFromPoint(x, y) : null;
    return hit && element.contains(hit) ? [{ testId, x, y }] : [];
  };
  const all = (selector: string) => Array.from(document.querySelectorAll(selector));

  return {
    focus: focused === null ? "outside" : active === cursor ? "cursor" : focused === "other" ? "elsewhereInGrid" : focused,
    tabStops: [box, ...Array.from(box.querySelectorAll('[tabindex="0"]'))].filter((element) => element.getAttribute("tabindex") === "0").map(kindOf),
    cursor: cursor && cursorRow ? {
      level: cursor.closest("[data-grid-level]")?.getAttribute("data-grid-level") ?? "",
      orderKey: orderKeyOf(cursorRow),
      rowKey: cursorRow.getAttribute("data-row-key") ?? "",
      colId: cursor.getAttribute("data-col-id") ?? "",
    } : null,
    expandedOrders: all(`${ROW}[data-expanded="true"]`).map(orderKeyOf),
    cells: all(CELL).flatMap((cell) => targetOf(cell, `cell:${cell.closest(ROW)?.getAttribute("data-row-id")}:${cell.getAttribute("data-col-id")}`)),
    chevrons: all('[data-grid-part="expand-chevron"]').flatMap((chevron) => targetOf(chevron, `chevron:${orderKeyOf(chevron.closest(ROW)!)}`)),
    buttons: all("button[data-testid]").flatMap((button) => targetOf(button, button.getAttribute("data-testid")!)),
  };
});

/** Simplified summary of the most recent Bombadil action for property assertions. */
export type LastAction = { kind: "key"; code: number } | { kind: "click"; testId: string } | { kind: "other" };

// At run time a fingerprint's fields are in snake case, whatever its type says.
type RawAction = { PressKey?: { code: number }; Click?: { fingerprint?: { test_id?: string; testId?: string } } } | string | null;

export const lastAction = extract((state: State): LastAction => {
  const raw = state.lastAction as unknown as RawAction;
  if (raw === null || typeof raw === "string") return { kind: "other" };
  if (raw.PressKey) return { kind: "key", code: raw.PressKey.code };
  if (raw.Click) return { kind: "click", testId: raw.Click.fingerprint?.test_id ?? raw.Click.fingerprint?.testId ?? "" };
  return { kind: "other" };
});
