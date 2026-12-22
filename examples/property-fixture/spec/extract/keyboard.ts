// Reads where the cursor and keyboard focus are, what Tab can reach in the
// grid, and what the pointer can press. It reads the page as a user meets it:
// the DOM alone, and nothing from the grid's runtime.
import { extract, type State } from "@antithesishq/bombadil/browser";

/** Something in view that a click reaches: `testId` names it in the trace and to the rules. */
export type ClickTarget = { testId: string; x: number; y: number };

export type KeyboardDigest = {
  /**
   * "cursor" is the cursor's cell or row, "box" the grid's outermost box,
   * "retry" a Retry button, "elsewhereInGrid" anything else in the grid, and
   * "outside" the rest of the page.
   */
  focus: "cursor" | "box" | "retry" | "elsewhereInGrid" | "outside";
  /** What each element with `tabindex="0"` is, of the outermost box and all in it. */
  tabStops: ("box" | "retry" | "other")[];
  /** The cursor's cell. `orderKey` is the order it is on, or whose line it is on. */
  cursor: { level: string; orderKey: string; rowKey: string; colId: string } | null;
  /** The keys of the orders whose lines are on the page. */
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

/** The key of the order that `row` is, or that it is a line of: the lines come after their order's row in one list. */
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

/** What the user did last, as the rules ask for it. */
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
