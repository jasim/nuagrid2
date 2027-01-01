// @vitest-environment happy-dom
// The menu of a column as a user opens it from the header or the keyboard, through the real
// grid over rows in memory. The host's part is a form that filters by a minimum.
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
  rowsBetween,
  text,
  topics,
  type ColumnMenuContentRenderer,
  type ColumnSchema,
  type GridSchema,
  type LevelPath,
  type ReactGridRuntime,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const orderColumns: readonly ColumnSchema[] = [
  text({ id: "customer", name: "Customer", edit: "default", isSortable: true }),
  number({ id: "total", name: "Total", edit: "default", isSortable: true }),
  text({ id: "note", name: "Note" }),
];
const lineColumns: readonly ColumnSchema[] = [number({ id: "qty", name: "Qty", isSortable: true })];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { name: "orders", rowHeaderColumn: "none", childLevels: ["lines"], options: {}, columns: orderColumns },
    lines: {
      name: "lines",
      label: "Order lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: lineColumns,
    },
  },
};
const line = (rowKey: string, qty: number) => ({ rowKey, levelName: "lines", values: { qty } });
const order = (rowKey: string, customer: string, total: number, quantities: readonly number[] = []) => ({
  rowKey,
  levelName: "orders",
  values: { customer, total },
  childLevels: { lines: quantities.map((qty, index) => line(`${rowKey}-${index}`, qty)) },
});
const ordersPath = createRootPath("orders");

const source = () =>
  createInMemoryDataSource([order("1", "Bo", 20, [5, 1]), order("2", "Ann", 30), order("3", "Cy", 10)], {
    columns: { orders: orderColumns, lines: lineColumns },
  });

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

const filterByMinimum: ColumnMenuContentRenderer = ({ path, column, close }) => (
  <form
    onSubmit={(event) => {
      event.preventDefault();
      const value = Number(new FormData(event.currentTarget).get("min"));
      const { query } = runtime.read(topics.level(path))!;
      void runtime.setQuery(path, {
        ...query,
        filter: { conditions: [{ colId: column.id, operator: "gte", value }], search: "" },
      });
      close();
    }}
  >
    <input name="min" aria-label={`Least ${column.name}`} autoFocus />
  </form>
);

async function mount(renderColumnMenuContent?: ColumnMenuContentRenderer) {
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot renderColumnMenuContent={renderColumnMenuContent} />
      </GridRuntimeProvider>,
    ),
  );
}

beforeEach(() => {
  runtime = createGridRuntime({ schema, dataSource: source(), areDetailsExpandedByDefault: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const header = (colId: string) =>
  container.querySelector<HTMLElement>(`[data-grid-part="header-cell"][data-col-id="${colId}"]`);
const menuButton = (colId: string) => header(colId)?.querySelector<HTMLElement>("button") ?? null;
/** A press as the browser sends it: the button goes down, comes up, and that is a click. */
const press = (element: Element) =>
  act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  });
const pressKey = (init: KeyboardEventInit) =>
  act(async () =>
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })),
  );
const menu = () => document.querySelector<HTMLElement>('[data-grid-part="column-menu"]');
const buttonNamed = (name: string) =>
  [...menu()!.querySelectorAll("button")].find(({ textContent }) => textContent === name)!;
const isMenuGone = () => vi.waitFor(() => expect(menu()).toBeNull());
const rowsAt = (path: LevelPath) => {
  const rows = runtime.read(topics.listedRows(path))!;
  return rowsBetween(rows, 0, runtime.read(topics.level(path))!.rowCount).map(({ id }) => id);
};
const sortOf = (path: LevelPath) => runtime.read(topics.level(path))!.query.sort ?? [];
async function putCursorOn(colId: string) {
  await act(async () => runtime.dispatch({ do: "moveCursor", to: { rowId: rowsAt(ordersPath)[0], colId } }));
  act(() => container.querySelector<HTMLElement>(`[data-grid-part="row"] [data-col-id="${colId}"]`)!.focus());
}
describe("the menu of a column", () => {
  it("opens from the header without sorting, sorts by this column alone, and closes", async () => {
    await mount(filterByMinimum);
    await act(async () => void runtime.setQuery(ordersPath, { sort: [{ colId: "customer", direction: "ascending" }] }));
    await press(menuButton("total")!);
    expect(menu()!.textContent).toContain("Total");
    expect(sortOf(ordersPath)).toEqual([{ colId: "customer", direction: "ascending" }]);
    await press(buttonNamed("Sort descending"));
    expect(sortOf(ordersPath)).toEqual([{ colId: "total", direction: "descending" }]);
    await isMenuGone();
  });

  it("closes by a second press on its button", async () => {
    await mount(filterByMinimum);
    await press(menuButton("total")!);
    await press(menuButton("total")!);
    await isMenuGone();
  });

  it("has a button only where the column sorts and the host has something to put in it", async () => {
    await mount(filterByMinimum);
    expect(menuButton("total")).not.toBeNull();
    expect(menuButton("note")).toBeNull();
    await mount();
    expect(menuButton("total")).toBeNull();
  });

  it("opens by Alt+Down on a cell, and gives the focus back to the cell at Escape", async () => {
    await mount();
    await putCursorOn("total");
    const cell = document.activeElement;
    await pressKey({ key: "ArrowDown", altKey: true });
    expect(menu()!.textContent).toContain("Total");
    await vi.waitFor(() => expect(menu()!.contains(document.activeElement)).toBe(true));
    await pressKey({ key: "Escape" });
    await isMenuGone();
    await vi.waitFor(() => expect(document.activeElement).toBe(cell));
  });

  it("opens none by Alt+Down on a column that does not sort", async () => {
    await mount(filterByMinimum);
    await putCursorOn("note");
    await pressKey({ key: "ArrowDown", altKey: true });
    expect(menu()).toBeNull();
  });

  it("stays closed while an open editor holds text that is no number", async () => {
    await mount(filterByMinimum);
    await putCursorOn("total");
    await act(async () => void runtime.openEdit({ kind: "enter" }, { rowId: rowsAt(ordersPath)[0], colId: "total" }));
    const input = container.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ten");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(menuButton("customer")!);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(input);
  });
});

describe("a filter on the rows under a row", () => {
  const filterLines = async (min: string) => {
    await press(menuButton("qty")!);
    const input = menu()!.querySelector("input")!;
    input.value = min;
    await act(async () => input.form!.requestSubmit());
  };
  const quantities = () =>
    [...container.querySelectorAll('[data-grid-part="row"] [data-col-id="qty"]')].map(({ textContent }) => textContent);

  it("is set from the header of that list, and leaves the other lists as they are", async () => {
    await mount(filterByMinimum);
    expect(quantities()).toEqual(["5", "1"]);
    await filterLines("2");
    expect(quantities()).toEqual(["5"]);
    expect(rowsAt(ordersPath)).toHaveLength(3);
  });

  it("keeps the heading and the headers when nothing matches, so that it can be changed", async () => {
    await mount(filterByMinimum);
    await filterLines("100");
    expect(quantities()).toEqual([]);
    expect(container.textContent).toContain("Order lines");
    await filterLines("1");
    expect(quantities()).toEqual(["5", "1"]);
  });
});
