// @vitest-environment happy-dom
// A level that ends in a total as a user sees it, through the real grid, over rows in memory that a host totals.
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendTotalRow,
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  text,
  type ColumnSchema,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns: readonly ColumnSchema[] = [
  text({ id: "item", name: "Item", edit: "default" }),
  number({ id: "amount", name: "Amount", edit: "default", aggregate: "sum" }),
  number({ id: "weight", name: "Weight", aggregate: "sum" }),
  { id: "print", name: "", renderCell: () => <button type="button">Print</button> },
];
const schema: GridSchema = {
  rootLevelName: "lines",
  levels: {
    lines: { name: "lines", rowHeaderColumn: "none", childLevels: [], options: { canCreateDrafts: true }, columns },
  },
};
const line = (rowKey: string, amount: number): RowNode => ({
  rowKey,
  levelName: "lines",
  values: { item: rowKey, amount },
});

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(() => {
  const lines = createInMemoryDataSource([line("Kettle", 10), line("Grinder", 20)]);
  const totalRow = { rowKey: "total", levelName: "lines", values: { item: "Total" } };
  runtime = createGridRuntime({
    schema,
    dataSource: {
      ...lines,
      fetch: (request) => ({ nodes: appendTotalRow(lines.fetch(request).nodes, columns, totalRow) }),
    },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <StrictMode>
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>
      </StrictMode>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const rows = () => [...container.querySelectorAll<HTMLElement>('[data-grid-part="row"]')];
const cellOf = (row: HTMLElement, colId: string) => row.querySelector<HTMLElement>(`[data-col-id="${colId}"]`)!;
/** Each row by its item and amount. */
const shown = () => rows().map((row) => ["item", "amount"].map((colId) => cellOf(row, colId).textContent).join(" "));
const pressOn = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })));
const pressKey = (key: string) =>
  act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

describe("a level that ends in a total", () => {
  it("has the total below a line that is typed into the blank row, and counts the line once it is saved", async () => {
    expect(shown()).toEqual(["Kettle 10", "Grinder 20", " ", "Total 30"]);
    pressOn(cellOf(rows()[2], "item"));
    await pressKey("F");
    await pressKey("Tab");
    await pressKey("Escape");
    expect(shown()).toEqual(["Kettle 10", "Grinder 20", "F ", " ", "Total 30"]);
    // Enter saves the amount and leaves the row, which saves the line.
    await pressKey("5");
    await pressKey("Enter");
    expect(shown()).toEqual(["Kettle 10", "Grinder 20", "F 5", " ", "Total 35"]);
    expect(rows().at(-1)!.dataset.rowKind).toBe("summary");
  });

  it("has a total that the cursor can be on, that opens no editor and draws nothing where it has no value", async () => {
    const total = rows().at(-1)!;
    pressOn(cellOf(total, "amount"));
    await pressKey("7");
    expect(container.querySelector("input")).toBeNull();
    expect(cellOf(total, "amount").dataset.cursor).toBe("true");
    // No line has a weight, so their total is `null`.
    expect([cellOf(total, "weight"), cellOf(total, "print")].map(({ textContent }) => textContent)).toEqual(["", ""]);
    expect(cellOf(rows()[0], "print").textContent).toBe("Print");
  });
});
