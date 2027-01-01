// @vitest-environment happy-dom
// Sorting a list by its column headers as a user does, through the real grid, over rows in memory.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  text,
  topics,
  type ColumnSchema,
  type DataSource,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns: readonly ColumnSchema[] = [
  text({ id: "customer", name: "Customer", edit: "default", isSortable: true }),
  number({ id: "total", name: "Total", edit: "default", isSortable: true }),
  text({ id: "note", name: "Note" }),
  { id: "print", name: "Print", renderCell: () => "Print" },
];
const lineColumns: readonly ColumnSchema[] = [number({ id: "qty", name: "Qty", isSortable: true })];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { name: "orders", rowHeaderColumn: "none", childLevels: ["lines"], options: {}, columns },
    lines: { name: "lines", rowHeaderColumn: "none", childLevels: [], options: {}, columns: lineColumns },
  },
};
const line = (rowKey: string, qty: number): RowNode => ({ rowKey, levelName: "lines", values: { qty } });
const order = (rowKey: string, total: number, lines: RowNode[] = []): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { customer: `Customer ${rowKey}`, total },
  childLevels: { lines },
});

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;
let fetch: ReturnType<typeof vi.fn<DataSource["fetch"]>>;
/** Set to hold the answers back until it settles. */
let answersWait: Promise<void> | undefined;

beforeEach(async () => {
  answersWait = undefined;
  const orders = createInMemoryDataSource(
    [order("a", 20, [line("a1", 2), line("a2", 1)]), order("b", 30, [line("b1", 2), line("b2", 1)]), order("c", 10)],
    { columns: { orders: columns, lines: lineColumns } },
  );
  fetch = vi.fn<DataSource["fetch"]>(async (request) => {
    await answersWait;
    return orders.fetch(request);
  });
  runtime = createGridRuntime({
    schema,
    dataSource: { ...orders, fetch },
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
  fetch.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const header = (colId: string) =>
  container.querySelector<HTMLElement>(`[data-grid-part="header-cell"][data-col-id="${colId}"]`)!;
const arrowOf = (colId: string) =>
  header(colId).querySelector('[data-grid-part="header-sort-indicator"]')?.textContent ?? null;
const rowKeys = (levelName = "orders") =>
  [...container.querySelectorAll<HTMLElement>('[data-grid-part="row"]')]
    .filter((row) => row.closest("[data-grid-level]")!.getAttribute("data-grid-level") === levelName)
    .map((row) => row.getAttribute("data-row-key"));
const cell = (rowKey: string, colId: string) =>
  container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`)!;
const input = () => container.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input');
const pressOn = (element: Element, { shiftKey = false } = {}) =>
  act(async () =>
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, shiftKey })),
  );
/** Opens the editor of the cell and types `value` in it. */
const typeIn = async (editedCell: HTMLElement, value: string) => {
  await pressOn(editedCell);
  await act(async () =>
    editedCell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input()!.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
};

describe("a press on a column's header", () => {
  it("sorts ascending, then descending, then not at all, and the header says which", async () => {
    expect(rowKeys()).toEqual(["a", "b", "c"]);
    expect(header("total").getAttribute("aria-sort")).toBe("none");
    expect(arrowOf("total")).toBeNull();

    await pressOn(header("total"));
    expect(rowKeys()).toEqual(["c", "a", "b"]);
    expect(header("total").getAttribute("aria-sort")).toBe("ascending");
    expect(arrowOf("total")).toBe("▲");
    expect(header("customer").getAttribute("aria-sort")).toBe("none");

    await pressOn(header("total"));
    expect(rowKeys()).toEqual(["b", "a", "c"]);
    expect(header("total").getAttribute("aria-sort")).toBe("descending");
    expect(arrowOf("total")).toBe("▼");

    await pressOn(header("total"));
    expect(rowKeys()).toEqual(["a", "b", "c"]);
    expect(header("total").getAttribute("aria-sort")).toBe("none");
    expect(arrowOf("total")).toBeNull();
  });

  it("with Shift sorts by a second column too, and each header shows its rank until one is left", async () => {
    await typeIn(cell("c", "customer"), "Customer a");
    await pressOn(header("customer"));
    expect(rowKeys()).toEqual(["a", "c", "b"]);

    await pressOn(header("total"), { shiftKey: true });
    expect(rowKeys()).toEqual(["c", "a", "b"]);
    expect([arrowOf("customer"), arrowOf("total")]).toEqual(["▲1", "▲2"]);

    await pressOn(header("total"), { shiftKey: true });
    expect(rowKeys()).toEqual(["a", "c", "b"]);
    expect([arrowOf("customer"), arrowOf("total")]).toEqual(["▲1", "▼2"]);

    await pressOn(header("total"));
    expect([arrowOf("customer"), arrowOf("total")]).toEqual([null, null]);
  });

  it("turns the arrow at once, before the rows come, and marks the rows that they are to replace", async () => {
    const isMarked = () => container.querySelector('[aria-busy="true"][data-other-list-asked="true"]') !== null;
    let answer = () => {};
    answersWait = new Promise<void>((resolve) => (answer = resolve));
    await pressOn(header("total"));
    expect(arrowOf("total")).toBe("▲");
    expect(rowKeys()).toEqual(["a", "b", "c"]);
    expect(isMarked()).toBe(true);
    await act(async () => answer());
    expect(rowKeys()).toEqual(["c", "a", "b"]);
    expect(isMarked()).toBe(false);
  });

  it.each(["note", "print"])("does nothing where the column cannot be sorted by: %s", async (colId) => {
    await pressOn(header(colId));
    expect(fetch).not.toHaveBeenCalled();
    expect(header(colId).hasAttribute("aria-sort")).toBe(false);
  });

  it("sorts the lines of the order it is in, and of no other", async () => {
    await pressOn(header("qty"));
    expect(rowKeys("lines")).toEqual(["a2", "a1", "b1", "b2"]);
    expect(rowKeys()).toEqual(["a", "b", "c"]);
  });

  it("leaves the cursor on its row, with keyboard focus", async () => {
    await pressOn(cell("a", "customer"));
    act(() => cell("a", "customer").focus());
    await pressOn(header("total"));
    expect(rowKeys()).toEqual(["c", "a", "b"]);
    expect(document.activeElement).toBe(cell("a", "customer"));
  });

  it("saves what is typed in an open editor, and then sorts", async () => {
    await typeIn(cell("a", "total"), "5");
    await pressOn(header("total"));
    expect(input()).toBeNull();
    expect(cell("a", "total").textContent).toBe("5");
    expect(rowKeys()).toEqual(["a", "c", "b"]);
    expect(document.activeElement).toBe(cell("a", "total"));
  });

  it("does not sort while an editor holds text that cannot be parsed, and leaves the editor open", async () => {
    await typeIn(cell("a", "total"), "five");
    await pressOn(header("total"));
    expect(input()!.value).toBe("five");
    expect(document.activeElement).toBe(input());
    expect(runtime.read(topics.level(createRootPath("orders")))?.query).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
  });
});
