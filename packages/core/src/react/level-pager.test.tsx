// @vitest-environment happy-dom
// Turning the pages of a list as a user does, with the pager beside the real grid, over rows in memory that a host cuts into pages.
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
import { cutPage } from "../core/data-source";
import { RowId } from "../core/shared";
import { LevelPager } from "./LevelPager";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns: readonly ColumnSchema[] = [
  text({ id: "customer", name: "Customer", edit: "default" }),
  number({ id: "total", name: "Total" }),
];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: { orders: { name: "orders", rowHeaderColumn: "none", childLevels: [], options: {}, columns } },
};
const ordersPath = createRootPath("orders");
const createOrders = (count: number): RowNode[] =>
  Array.from({ length: count }, (_, index) => ({
    rowKey: String(index + 1),
    levelName: "orders",
    values: { customer: `Customer ${index + 1}`, total: index },
  }));

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

/** Draws `count` orders in pages of two, from page `number` on. `isCounted` says whether the source knows how many pages there are. */
const drawOrders = async (
  count: number,
  { number = 1, isCounted = true, isPagerDrawn = true, fetch }: Partial<DrawOptions> = {},
) => {
  const orders = createInMemoryDataSource(createOrders(count));
  const fetchPage: DataSource["fetch"] = async (request) => {
    const { nodes, page } = cutPage(orders.fetch(request).nodes, request.page, 2);
    return { nodes, page: isCounted ? page : { number: page.number, isLast: page.isLast } };
  };
  runtime = createGridRuntime({
    schema,
    dataSource: { ...orders, fetch: fetch ?? fetchPage },
    initialPages: { orders: { number } },
  }) as unknown as ReactGridRuntime;
  await act(async () =>
    root.render(
      <>
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>
        {isPagerDrawn ? <LevelPager runtime={runtime} path={ordersPath} /> : null}
      </>,
    ),
  );
};
type DrawOptions = {
  readonly number: number;
  readonly isCounted: boolean;
  readonly isPagerDrawn: boolean;
  readonly fetch: DataSource["fetch"];
};

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const pager = () => container.querySelector<HTMLElement>('[data-grid-part="pager"]');
const button = (name: string) =>
  [...pager()!.querySelectorAll("button")].find(({ textContent }) => textContent === name)!;
const label = () => pager()!.querySelector('[data-grid-part="pager-label"]')!.textContent;
const cell = (rowKey: string, colId = "customer") =>
  container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`)!;
const cursorRow = () => {
  const cursor = runtime.read(topics.cursor());
  return cursor.at === "none" ? null : RowId.rowKey(cursor.rowId);
};
const pressOn = (element: Element) =>
  act(async () => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })));
/** A press with the pointer, which gives the button focus as the browser does. */
const clickOn = (name: string) =>
  act(async () => {
    const pressed = button(name);
    pressed.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    pressed.focus();
    pressed.click();
  });
/** A key pressed on what has focus. As in a browser, Enter that nobody kept from it clicks the button that has focus once the key was heard. */
const pressKey = async (key: string) => {
  const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => {
    document.activeElement!.dispatchEvent(down);
    const { activeElement } = document;
    if (key === "Enter" && !down.defaultPrevented && activeElement instanceof HTMLButtonElement) activeElement.click();
  });
  return down.defaultPrevented ? "prevented" : "left to the browser";
};
const type = (value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });

describe("the pager", () => {
  it("says which page is on screen, and turns to the others", async () => {
    await drawOrders(10, { number: 2 });
    expect(label()).toBe("Page 2 of 5");
    await clickOn("Next");
    expect(label()).toBe("Page 3 of 5");
    expect(cell("5")).not.toBeNull();
    await clickOn("Last");
    expect(label()).toBe("Page 5 of 5");
    await clickOn("Previous");
    expect(label()).toBe("Page 4 of 5");
    await clickOn("First");
    expect(label()).toBe("Page 1 of 5");
    expect(cell("1")).not.toBeNull();
  });

  it("leads nowhere before the first page or after the last", async () => {
    await drawOrders(4);
    const disabled = () => ["First", "Previous", "Next", "Last"].filter((name) => button(name).disabled);
    expect(disabled()).toEqual(["First", "Previous"]);
    await clickOn("Last");
    expect(disabled()).toEqual(["Next", "Last"]);
  });

  it("has no Last, and no count, for a data source that does not count its pages", async () => {
    await drawOrders(10, { number: 2, isCounted: false });
    expect(label()).toBe("Page 2");
    expect(button("Last")).toBeUndefined();
    expect(button("Next").disabled).toBe(false);
  });

  it("draws nothing for a list of one page, or one that is not in pages", async () => {
    await drawOrders(2);
    expect(pager()).toBeNull();
    runtime.dispose();
    await drawOrders(2, { fetch: async () => ({ nodes: createOrders(2) }) });
    expect(cell("2")).not.toBeNull();
    expect(pager()).toBeNull();
  });

  it("counts from the page on screen until the next one is in", async () => {
    let answer = () => {};
    const orders = createOrders(10);
    const fetch = vi.fn<DataSource["fetch"]>(async ({ page }) => {
      if (page.number > 1) await new Promise<void>((resolve) => (answer = resolve));
      return cutPage(orders, page, 2);
    });
    await drawOrders(10, { fetch });
    await clickOn("Next");
    await clickOn("Next");
    expect(label()).toBe("Page 1 of 5");
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => answer());
    expect(label()).toBe("Page 2 of 5");
  });

  it("keeps focus when it is pressed with the pointer", async () => {
    await drawOrders(10);
    await pressOn(cell("1"));
    await clickOn("Next");
    expect(label()).toBe("Page 2 of 5");
    expect(document.activeElement).toBe(button("Next"));
  });

  it("keeps focus when it is pressed with the pointer after a key in the grid led to it", async () => {
    await drawOrders(10);
    await pressOn(cell("2"));
    await pressKey("ArrowDown");
    await clickOn("Next");
    expect(document.activeElement).toBe(button("Next"));
  });
});

describe("the keys that lead from the rows to the pager and back", () => {
  it("turn page after page, to the last: Down to Next, and Enter to the first row of the page that comes", async () => {
    await drawOrders(6);
    await pressOn(cell("2", "total"));
    expect(await pressKey("ArrowDown")).toBe("prevented");
    expect(document.activeElement).toBe(button("Next"));
    expect(cursorRow()).toBe("2");

    await pressKey("Enter");
    expect(label()).toBe("Page 2 of 3");
    expect(document.activeElement).toBe(cell("3", "total"));

    await pressKey("ArrowDown");
    await pressKey("ArrowDown");
    await pressKey("Enter");
    expect(label()).toBe("Page 3 of 3");
    expect(button("Next").disabled).toBe(true);
    expect(document.activeElement).toBe(cell("5", "total"));
  });

  it("turn back: Up to Previous, and Enter to the last row of the page before", async () => {
    await drawOrders(6, { number: 2 });
    await pressOn(cell("3"));
    await pressKey("ArrowUp");
    expect(document.activeElement).toBe(button("Previous"));
    await pressKey("Enter");
    expect(label()).toBe("Page 1 of 3");
    expect(document.activeElement).toBe(cell("2"));
  });

  it.each([
    ["Next", "4", "ArrowDown", "ArrowUp"],
    ["Previous", "3", "ArrowUp", "ArrowDown"],
  ])("go back from %s without turning the page", async (name, rowKey, arrowToPager, arrowToRows) => {
    await drawOrders(6, { number: 2 });
    await pressOn(cell(rowKey));
    await pressKey(arrowToPager);
    expect(await pressKey(arrowToPager)).toBe("prevented");
    expect(document.activeElement).toBe(button(name));

    expect(await pressKey(arrowToRows)).toBe("prevented");
    expect(document.activeElement).toBe(cell(rowKey));
    expect(label()).toBe("Page 2 of 3");
  });

  it.each([
    ["Next", 1, "2", "ArrowDown"],
    ["Previous", 2, "3", "ArrowUp"],
  ])("lead to %s also after Escape has left the cell", async (name, number, rowKey, arrowToPager) => {
    await drawOrders(6, { number });
    await pressOn(cell(rowKey));
    await pressKey("Escape");
    expect(document.activeElement).not.toBe(cell(rowKey));
    await pressKey(arrowToPager);
    expect(document.activeElement).toBe(button(name));
  });

  it("leave focus where the user has put it before the page comes", async () => {
    let answer = () => {};
    const orders = createOrders(6);
    await drawOrders(6, {
      fetch: async ({ page }) => {
        if (page.number > 1) await new Promise<void>((resolve) => (answer = resolve));
        return cutPage(orders, page, 2);
      },
    });
    await pressOn(cell("2"));
    await pressKey("ArrowDown");
    await pressKey("Enter");
    act(() => button("Last").focus());
    await act(async () => answer());
    expect(label()).toBe("Page 2 of 3");
    expect(document.activeElement).toBe(button("Last"));
  });

  it("leave focus on Next when the page cannot be fetched", async () => {
    const orders = createOrders(6);
    await drawOrders(6, {
      fetch: async ({ page }) => {
        if (page.number > 1) throw new Error("no connection");
        return cutPage(orders, page, 2);
      },
    });
    await pressOn(cell("2"));
    await pressKey("ArrowDown");
    await pressKey("Enter");
    expect(label()).toBe("Page 1 of 3");
    expect(document.activeElement).toBe(button("Next"));
    expect(cursorRow()).toBe("2");
  });

  it("save an edit that Enter ends on the last row, and do not turn the page by the same Enter", async () => {
    await drawOrders(6);
    await pressOn(cell("2"));
    await pressKey("Enter");
    await type("Fabrikam");
    await pressKey("Enter");
    expect(cell("2").textContent).toBe("Fabrikam");
    expect(document.activeElement).toBe(button("Next"));
    expect(label()).toBe("Page 1 of 3");
  });

  it("stay in the rows where the host has placed no pager", async () => {
    await drawOrders(6, { isPagerDrawn: false });
    await pressOn(cell("2"));
    await pressKey("ArrowDown");
    expect(document.activeElement).toBe(cell("2"));
    await pressKey("ArrowUp");
    expect(document.activeElement).toBe(cell("1"));
  });

  it("do not include Tab, which goes from the last cell to the first", async () => {
    await drawOrders(6);
    await pressOn(cell("2", "total"));
    await pressKey("Tab");
    expect(document.activeElement).toBe(cell("1"));
  });
});
