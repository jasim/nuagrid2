// What the loading rules compare: each level as it is drawn, and the store it
// should have come from. Rows are read as their keys and their text, in the
// columns that show a value just as it is.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type {} from "../../src/fixture.ts";
import type { UnansweredFetch } from "../../src/orders-store.ts";
import { BOX, isGridMounted, LEVEL, levelLabelOf, orderKeyOf, RETRY, ROW } from "./dom.ts";

/** A row's key and its text, as one string: `"1001: SO-1001 | Northwind Cafe | …"`. */
type RowText = string;

export type MountedLevel = {
  label: string;
  rows: RowText[];
  isBusy: boolean;
  isLoadingShown: boolean;
  isErrorShown: boolean;
  isRetryShown: boolean;
};

export type LoadingDigest = {
  /** As the page's own button says. */
  isGridMounted: boolean;
  mountedLevels: MountedLevel[];
  /** Orders mounted as expanded, by key. */
  expandedOrderKeys: string[];
  /** How many rows are mounted, and how many different ones. */
  mountedRowCount: number;
  differentRowCount: number;
  /** The level whose Retry button has the focus. */
  focusedRetryLevelLabel: string | null;
  source: {
    rowsByLevel: Record<string, RowText[]>;
    unansweredFetches: UnansweredFetch[];
    failedLevels: string[];
    sentFetchCount: number;
  };
};

const PLAIN_COLUMNS: Record<string, string[]> = {
  orders: ["number", "customer", "channel", "status", "units"],
  lines: ["sku", "item", "qty"],
};

const rowText = (rowKey: string, levelName: string, textIn: (colId: string) => string): RowText =>
  `${rowKey}: ${PLAIN_COLUMNS[levelName].map(textIn).join(" | ")}`;

function mountedLevelOf(level: Element): MountedLevel {
  const levelName = level.getAttribute("data-grid-level") ?? "";
  const body = level.querySelector('[data-grid-part="body"]')!;
  const children = Array.from(body.children);
  const statusOf = (status: string) => children.find((child) => child.getAttribute("data-grid-status") === status);
  return {
    label: levelLabelOf(level),
    rows: children
      .filter((child) => child.matches(ROW))
      .map((row) =>
        rowText(
          row.getAttribute("data-row-key") ?? "",
          levelName,
          (colId) => row.querySelector(`[data-col-id="${colId}"]`)?.textContent ?? "",
        ),
      ),
    isBusy: level.getAttribute("aria-busy") === "true",
    isLoadingShown: statusOf("loading") !== undefined,
    isErrorShown: statusOf("error") !== undefined,
    isRetryShown: statusOf("error")?.querySelector(RETRY) != null,
  };
}

export const loading = extract(({ document, window }: State): LoadingDigest => {
  const { store } = window.fixture;
  const all = (selector: string) => Array.from(document.querySelectorAll(selector));
  const rowIds = all(`${BOX} ${ROW}`).map((row) => row.getAttribute("data-row-id"));
  const focusedRetry = document.activeElement?.closest(RETRY);

  const rowsByLevel: Record<string, RowText[]> = {};
  const addLevel = (label: string, rows: ReturnType<typeof store.orders>) => {
    rowsByLevel[label] = rows.map(({ rowKey, levelName, values }) =>
      rowText(rowKey, levelName, (colId) => String(values[colId])),
    );
  };
  addLevel("orders", store.orders());
  for (const { rowKey, childLevels } of store.orders())
    addLevel(`lines of ${rowKey}`, childLevels!.lines as ReturnType<typeof store.orders>);

  return {
    isGridMounted: isGridMounted(document),
    mountedLevels: all(LEVEL).map(mountedLevelOf),
    expandedOrderKeys: all(`${ROW}[data-expanded="true"]`).map(orderKeyOf),
    mountedRowCount: rowIds.length,
    differentRowCount: new Set(rowIds).size,
    focusedRetryLevelLabel: focusedRetry ? levelLabelOf(focusedRetry) : null,
    source: {
      rowsByLevel,
      unansweredFetches: [...store.unansweredFetches()],
      failedLevels: [...store.failedLevels()],
      sentFetchCount: store.sentFetchCount(),
    },
  };
});
