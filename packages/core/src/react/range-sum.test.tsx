// @vitest-environment happy-dom
// The sums under the highlighted cells, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RowId } from "../core/shared";
import {
  appendTotalRow,
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  currency,
  GridRuntimeProvider,
  NuagridRoot,
  percentage,
  text,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns = [
  text({ id: "memo", name: "Memo", edit: "default" }),
  currency({ id: "debit", name: "Debit", edit: "default", isRolledUp: true }),
  currency({ id: "credit", name: "Credit", edit: "default" }),
  percentage({ id: "share", name: "Share" }),
];
const schema: GridSchema = {
  rootLevelName: "entries",
  levels: {
    entries: { name: "entries", childLevels: ["parts"], options: {}, columns },
    parts: { name: "parts", childLevels: [], options: {}, columns: [columns[1]] },
  },
};
const entry = (rowKey: string, values: RowNode["values"], parts: readonly number[] = []): RowNode => ({
  rowKey,
  levelName: "entries",
  values: { memo: rowKey, ...values },
  childLevels: {
    parts: parts.map((debit, index) => ({
      rowKey: `${rowKey} part ${index + 1}`,
      levelName: "parts",
      values: { debit },
    })),
  },
});
/** Costs has Travel and Meals under it. Its debit already includes theirs, and its credit is its own. */
const entries = [
  entry("Costs", { debit: 30, credit: 5 }),
  { ...entry("Travel", { debit: 10 }), depth: 1 },
  { ...entry("Meals", { debit: 20 }), depth: 1 },
  entry("Rent", { debit: 1200, share: 0.4 }, [1000, 200]),
  entry("Fee", { debit: "34.5", credit: -0.3, share: 0.1 }),
  entry("Refund", { debit: null, credit: 0.1 }),
  entry("Interest", { credit: 0.2 }),
];

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(async () => {
  const source = createInMemoryDataSource(entries);
  const totalRow = { rowKey: "total", levelName: "entries", values: { memo: "Total", debit: 1234.5 } };
  runtime = createGridRuntime({
    schema,
    dataSource: {
      ...source,
      fetch: (request) => {
        const answer = source.fetch(request);
        const isRoot = request.path === createRootPath("entries");
        return isRoot ? { nodes: appendTotalRow(answer.nodes, columns, totalRow) } : answer;
      },
    },
    areDetailsExpandedByDefault: true,
  }) as unknown as ReactGridRuntime;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>,
    ),
  );
  await act(() => runtime.whenIdle());
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const press = (rowKey: string, colId: string, init: MouseEventInit = {}) => {
  const cell = container.querySelector(`[data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`)!;
  act(() => void cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, ...init })));
};
const highlight = (from: readonly [string, string], to: readonly [string, string]) => {
  press(...from);
  press(...to, { shiftKey: true });
};
/** The sums on the page: the level that each is in, its column and its text. */
const sums = () =>
  [...container.querySelectorAll('[data-grid-part="range-sum-value"]')].map((value) => [
    value.closest("[data-grid-level]")!.getAttribute("data-grid-level"),
    value.closest("[data-col-id]")!.getAttribute("data-col-id"),
    value.textContent,
  ]);

describe("the sum of the highlighted cells", () => {
  it("stands under each column of numbers, in its format, and leaves the total row out", () => {
    highlight(["Rent", "memo"], ["total", "share"]);
    expect(sums()).toEqual([
      ["entries", "debit", "1,234.50"],
      ["entries", "credit", "0.00"],
      ["entries", "share", "50%"],
    ]);
  });

  it("is that of the highlighted rows, and goes with the range", () => {
    highlight(["Refund", "credit"], ["Interest", "credit"]);
    expect(sums()).toEqual([["entries", "credit", "0.30"]]);
    press("Rent", "debit");
    expect(sums()).toEqual([]);
  });

  it("counts a parent's amount that includes the rows under it, and passes over those rows", () => {
    highlight(["Costs", "debit"], ["Meals", "credit"]);
    expect(sums()).toEqual([
      ["entries", "debit", "30.00"],
      ["entries", "credit", "5.00"],
    ]);
    highlight(["Costs", "debit"], ["Travel", "debit"]);
    expect(sums()).toEqual([["entries", "debit", "30.00"]]);
  });

  it("is the same when the parent is collapsed", () => {
    highlight(["Costs", "debit"], ["Rent", "debit"]);
    expect(sums()).toEqual([["entries", "debit", "1,230.00"]]);
    const rowId = RowId.createForEntity(createRootPath("entries"), "Costs");
    act(() => void runtime.dispatch({ do: "setRowExpanded", rowId, isExpanded: false }));
    expect(container.querySelector('[data-row-key="Travel"]')).toBeNull();
    highlight(["Costs", "debit"], ["Rent", "debit"]);
    expect(sums()).toEqual([["entries", "debit", "1,230.00"]]);
  });

  it("adds the rows under a parent when the parent is not highlighted", () => {
    highlight(["Travel", "debit"], ["Meals", "debit"]);
    expect(sums()).toEqual([["entries", "debit", "30.00"]]);
  });

  it("is in the level that the range is in", () => {
    highlight(["Rent part 1", "debit"], ["Rent part 2", "debit"]);
    expect(sums()).toEqual([["parts", "debit", "1,200.00"]]);
  });

  it("is absent where no highlighted cell holds a number", () => {
    highlight(["Refund", "memo"], ["Interest", "debit"]);
    expect(sums()).toEqual([]);
  });

  it("follows a value that is written to a cell of the range", async () => {
    highlight(["Rent", "debit"], ["Fee", "debit"]);
    act(() => void runtime.writeCells(createRootPath("entries"), [{ rowKey: "Rent", colId: "debit", value: 100 }]));
    expect(sums()).toEqual([["entries", "debit", "134.50"]]);
    await act(() => runtime.whenIdle());
  });
});
