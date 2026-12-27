// Bombadil state extractor for keyboard navigation tests. Inspects only the
// rendered DOM (never the grid runtime) to report cursor placement, DOM focus,
// tab stops, and clickable targets.
import { extract, type State } from "@antithesishq/bombadil/browser";
import { BOX, CELL, levelLabelOf, orderKeyOf, RETRY, ROW } from "./dom.ts";

/** Visible clickable element coordinates and its `testId` for trace logging. */
export type ClickTarget = { testId: string; x: number; y: number };

export type KeyboardDigest = {
  /**
   * Where DOM focus currently sits: `"cursor"` (the cursor's cell or row),
   * `"box"` (the grid's outer container), `"retry"` (a level Retry button),
   * `"elsewhereInGrid"` (another element inside the grid), `"host"` (a control
   * of the page outside the grid), or `"body"` (nothing has it).
   */
  focus: "cursor" | "box" | "retry" | "elsewhereInGrid" | "host" | "body";
  /** `data-testid` of the host control with focus. */
  focusedHostControl: string | null;
  /** Classification of every element with `tabindex="0"` in the grid (including the outer container). */
  tabStops: ("box" | "retry" | "other")[];
  /** Active cursor cell (`orderKey` is the row's own order key, or its parent order's key for line items). `testId` is that of its `ClickTarget`. */
  cursor: { testId: string; levelName: string; orderKey: string; rowKey: string; colId: string } | null;
  /** Row keys of the mounted orders that are expanded. */
  expandedOrderKeys: string[];
  cells: ClickTarget[];
  chevrons: ClickTarget[];
  retries: ClickTarget[];
  /** The Retry of each entry in the list of failed saves, below the grid. */
  saveRetries: ClickTarget[];
  buttons: ClickTarget[];
};

/** The `testId` of a cell's `ClickTarget`. */
export const cellTestIdOf = (cell: Element) =>
  `cell:${cell.closest(ROW)?.getAttribute("data-row-id")}:${cell.getAttribute("data-col-id")}`;

export const keyboard = extract((state: State): KeyboardDigest => {
  const { document, window } = state;
  const box = document.querySelector(BOX);

  const kindOf = (element: Element) => (element === box ? "box" : element.matches(RETRY) ? "retry" : "other");
  const cursor = document.querySelector(`${BOX} [data-cursor="true"]`);
  const active = document.activeElement;
  const focusIn = (): KeyboardDigest["focus"] => {
    if (!active || active === document.body) return "body";
    if (!box?.contains(active)) return "host";
    if (active === cursor) return "cursor";
    const kind = kindOf(active);
    return kind === "other" ? "elsewhereInGrid" : kind;
  };
  const focus = focusIn();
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
    focus,
    focusedHostControl: focus === "host" ? active!.getAttribute("data-testid") : null,
    tabStops: all(`${BOX}[tabindex="0"], ${BOX} [tabindex="0"]`).map(kindOf),
    cursor:
      cursor && cursorRow
        ? {
            testId: cellTestIdOf(cursor),
            levelName: cursor.closest("[data-grid-level]")?.getAttribute("data-grid-level") ?? "",
            orderKey: orderKeyOf(cursorRow),
            rowKey: cursorRow.getAttribute("data-row-key") ?? "",
            colId: cursor.getAttribute("data-col-id") ?? "",
          }
        : null,
    expandedOrderKeys: all(`${ROW}[data-expanded="true"]`).map(orderKeyOf),
    cells: all(CELL).flatMap((cell) => targetOf(cell, cellTestIdOf(cell))),
    chevrons: all('[data-grid-part="expand-chevron"]').flatMap((chevron) =>
      targetOf(chevron, `chevron:${orderKeyOf(chevron)}`),
    ),
    retries: all(RETRY).flatMap((retry) => targetOf(retry, `retry:${levelLabelOf(retry)}`)),
    saveRetries: all('[data-grid-part="failed-write"] button:first-of-type').flatMap((retry, index) =>
      targetOf(retry, `save-retry:${index}`),
    ),
    buttons: all("button[data-testid]").flatMap((button) => targetOf(button, button.getAttribute("data-testid")!)),
  };
});
