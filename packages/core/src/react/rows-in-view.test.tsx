// @vitest-environment happy-dom
// A grid that mounts only the rows in view, scrolled with the page and used as in a short list. The page is
// 800 px high and gets its heights from `layOutPage`: a header of 30 px, orders of 33 px and lines of 31 px.
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addExpansionControl,
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  cutPage,
  GridRuntimeProvider,
  LevelPager,
  NuagridRoot,
  number,
  text,
  type DataSource,
  type GridRuntimeOptions,
  type GridSchema,
  type InMemoryDataSource,
  type ReactGridRuntime,
  type RowNode,
} from "./index";
import { LevelPath } from "../core/shared";
import { layOutPage, type PageLayout } from "../../testing/page-layout";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns = [
  addExpansionControl(number({ id: "number", name: "Number", isSortable: true })),
  text({ id: "customer", name: "Customer", edit: "default" }),
];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { name: "orders", rowHeaderColumn: "none", childLevels: ["lines"], options: {}, columns },
    lines: { name: "lines", rowHeaderColumn: "none", childLevels: [], options: {}, columns: columns.slice(1) },
  },
};
const ordersPath = createRootPath("orders");

const createLines = (count: number): RowNode[] =>
  Array.from({ length: count }, (_, index) => ({
    rowKey: `line${index}`,
    levelName: "lines",
    values: { customer: `Line ${index}` },
  }));
const createOrders = (count: number, lineCount = 0): RowNode[] =>
  Array.from({ length: count }, (_, index) => ({
    rowKey: `${index}`,
    levelName: "orders",
    values: { number: index, customer: `Customer ${index}` },
    childLevels: { lines: createLines(lineCount) },
  }));

let container: HTMLDivElement;
let root: Root;
let page: PageLayout;
let runtime: ReactGridRuntime;
/** Rows taller than 33 px, or 31 px for a line, by `data-row-key`. */
let tallRows: Record<string, number>;
/** How often React has rendered the grid. */
let renderCount: number;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  tallRows = {};
  renderCount = 0;
  page = layOutPage({
    windowHeight: 800,
    rowHeightOf: (row) => {
      const rowKey = row.getAttribute("data-row-key")!;
      return tallRows[rowKey] ?? (rowKey.startsWith("line") ? 31 : 33);
    },
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  page.remove();
  runtime.dispose();
});

const draw = (dataSource: DataSource, options: Partial<GridRuntimeOptions<GridSchema>> = {}) => {
  runtime = createGridRuntime({ schema, dataSource, mountedRows: "reported", ...options });
  return act(async () =>
    root.render(
      <>
        <GridRuntimeProvider runtime={runtime}>
          <Profiler id="grid" onRender={() => renderCount++}>
            <NuagridRoot />
          </Profiler>
        </GridRuntimeProvider>
        <LevelPager runtime={runtime} path={ordersPath} />
      </>,
    ),
  );
};

const orderKeys = () =>
  [...container.querySelectorAll('[data-grid-depth="0"] > [data-grid-part="body"] > [data-grid-part="row"]')].map(
    (row) => row.getAttribute("data-row-key"),
  );
const orderRow = (key: number | string) =>
  container.querySelector<HTMLElement>(
    `[data-grid-depth="0"] > [data-grid-part="body"] > [data-grid-part="row"][data-row-key="${key}"]`,
  );
const lineRow = (orderKey: number, line: number) => {
  const path = LevelPath.serialize(LevelPath.child(ordersPath, `${orderKey}`, "lines"));
  const level = [...container.querySelectorAll("[data-grid-path]")].find(
    (each) => each.getAttribute("data-grid-path") === path,
  );
  return level?.querySelector<HTMLElement>(`[data-row-key="line${line}"]`) ?? null;
};
const customerCell = (row: Element | null) => row!.querySelector<HTMLElement>('[data-col-id="customer"]')!;
const topOf = (element: Element | null) => element!.getBoundingClientRect().top;
const pressOn = (element: Element, detail = 1) =>
  act(async () => {
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail }));
  });

describe("a grid that mounts only the rows in view", () => {
  it("mounts these, ten more on each side, and blocks as tall as the others", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    expect(orderKeys().length).toBeLessThan(60);
    expect(orderRow(23)).not.toBeNull();
    expect(orderRow(999)).toBeNull();
    expect(page.pageHeight()).toBeGreaterThanOrEqual(30 + 1000 * 33);

    page.scrollTo(16_530);
    expect(orderKeys().length).toBeLessThan(60);
    expect(topOf(orderRow(500))).toBe(0);
    expect(orderRow(490)).not.toBeNull();
    expect(orderRow(534)).not.toBeNull();
    expect(orderRow(0)).toBeNull();
  });

  it("says how many rows the list has, and which one each row is", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(16_530);
    expect(container.querySelector('[data-grid-depth="0"]')!.getAttribute("aria-rowcount")).toBe("1000");
    expect(orderRow(500)!.getAttribute("aria-rowindex")).toBe("501");
    const blocks = [...container.querySelectorAll('[data-grid-part="spacer"]')];
    expect(blocks.map((block) => block.getAttribute("aria-hidden"))).toEqual(["true", "true"]);
  });

  it("mounts every row, and no block, when it was created to", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)), { mountedRows: "all" });
    expect(orderKeys()).toHaveLength(1000);
    expect(container.querySelector('[data-grid-part="spacer"]')).toBeNull();
  });

  it("mounts a row that is added at the end of a list in view", async () => {
    const source = createInMemoryDataSource(createOrders(5));
    await draw(source);
    await act(async () => source.replaceRows(createOrders(6)));
    expect(orderRow(5)).not.toBeNull();
  });

  it("mounts all of a shorter list that takes the place of one scrolled far down", async () => {
    const source = createInMemoryDataSource(createOrders(1000));
    await draw(source);
    page.scrollTo(30_000);
    await act(async () => source.replaceRows(createOrders(10)));
    expect(orderKeys()).toHaveLength(10);
  });

  it("goes on turning pages and sorting", async () => {
    const orders = createInMemoryDataSource(createOrders(1000), { columns: { orders: columns } });
    await draw({
      ...orders,
      fetch: async (request) => cutPage(orders.fetch(request).nodes, request.page, 400),
    });
    page.scrollTo(6600);
    const next = [...container.querySelectorAll("button")].find(({ textContent }) => textContent === "Next")!;
    await act(async () => next.click());
    expect(page.scrollTop()).toBe(6600);
    expect(orderRow(600)).not.toBeNull();
    expect(orderRow(200)).toBeNull();

    const header = container.querySelector('[data-grid-part="header-cell"][data-col-id="number"]')!;
    await pressOn(header);
    await pressOn(header);
    page.scrollTo(0);
    expect(orderKeys()[0]).toBe("999");
  });
});

describe("the cursor's row", () => {
  it("keeps its element and keyboard focus while it is scrolled far out of view and back", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(16_530);
    const cell = customerCell(orderRow(510));
    await pressOn(cell);
    cell.focus();
    const topOnPage = topOf(cell) + page.scrollTop();

    for (const top of [30_000, 0, 16_530]) {
      page.scrollTo(top);
      expect(customerCell(orderRow(510))).toBe(cell);
      expect(document.activeElement).toBe(cell);
      expect(topOf(cell) + page.scrollTop()).toBe(topOnPage);
    }
    expect(orderKeys()).toContain("500");
  });

  it("does not move the page when it is so far away that a browser rounds its place", async () => {
    page.roundPlaces();
    await draw(createInMemoryDataSource(createOrders(100_000)));
    await pressOn(customerCell(orderRow(13)));
    for (let eighth = 1; eighth < 8; eighth++) {
      const top = (page.pageHeight() * eighth) / 8;
      renderCount = 0;
      page.scrollTo(top);
      expect(renderCount).toBeLessThan(5);
      expect(Math.abs(page.scrollTop() - top)).toBeLessThan(0.25);
      expect(topOf(orderRow(Math.floor((top - 30) / 33)))).toBeLessThanOrEqual(0);
      expect(topOf(orderRow(Math.floor((top + 800 - 30) / 33)))).toBeGreaterThan(800 - 33);
    }
  });

  it("keeps the text typed in its editor", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    await pressOn(customerCell(orderRow(3)));
    await pressOn(customerCell(orderRow(3)), 2);
    const input = container.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Half a na");
    await act(async () => input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" })));

    page.scrollTo(30_000);
    page.scrollTo(0);
    expect(container.querySelector('[data-grid-part="editor-overlay"] input')).toBe(input);
    expect(input.value).toBe("Half a na");
  });

  it("stays when it is a line, with the order that it is under", async () => {
    await draw(createInMemoryDataSource(createOrders(1000, 3)), { areDetailsExpandedByDefault: true });
    const [order, line] = [orderRow(2)!, lineRow(2, 1)!];
    await pressOn(customerCell(line));
    page.scrollTo(100_000);
    expect(orderRow(1)).toBeNull();
    expect(orderRow(2)).toBe(order);
    expect(lineRow(2, 1)).toBe(line);
    expect(lineRow(2, 0)).toBeNull();
  });
});

describe("the lines of expanded orders", () => {
  /** Answers for lines only when `answerAll` is called, and keeps which orders' requests are out. */
  function createServer(orders: InMemoryDataSource) {
    const out = new Map<string, () => void>();
    const cancelled: string[] = [];
    const source: DataSource = {
      ...orders,
      fetch(request, signal) {
        const orderKey = LevelPath.parent(request.path)?.parentRowKey;
        if (orderKey === undefined) return orders.fetch(request, signal);
        return new Promise((resolve) => {
          out.set(orderKey, () => resolve(orders.fetch(request, signal)));
          signal.addEventListener("abort", () => {
            out.delete(orderKey);
            cancelled.push(orderKey);
          });
        });
      },
    };
    const answerAll = () =>
      act(async () => {
        for (const answer of out.values()) answer();
        out.clear();
      });
    return { source, out, cancelled, answerAll };
  }

  it("are asked for as the orders scroll in, and no longer when they have scrolled away", async () => {
    const { source, out, cancelled } = createServer(createInMemoryDataSource(createOrders(1000, 3)));
    await draw(source, { areDetailsExpandedByDefault: true });
    expect(out.has("0")).toBe(true);
    expect(out.has("900")).toBe(false);

    page.scrollTo(29_730);
    expect(cancelled).toContain("0");
    expect(out.has("0")).toBe(false);
    expect(out.has("900")).toBe(true);
  });

  it("take the room of other orders' lines while they load, so that the rows below stay", async () => {
    const { source, answerAll } = createServer(createInMemoryDataSource(createOrders(1000, 3)));
    await draw(source, { areDetailsExpandedByDefault: true });
    await answerAll();
    page.scrollTo(100_000);
    const inView = orderKeys().filter((key) => topOf(orderRow(key!)) >= 0 && topOf(orderRow(key!)) < 800);
    const tops = inView.map((key) => topOf(orderRow(key!)));
    await answerAll();
    expect(lineRow(Number(inView[0]), 0)).not.toBeNull();
    expect(inView.map((key) => topOf(orderRow(key!)))).toEqual(tops);
  });

  it("are mounted only in view, also in an order that has very many", async () => {
    await draw(createInMemoryDataSource(createOrders(3, 1000)), { areDetailsExpandedByDefault: true });
    page.scrollTo(10_000);
    expect(container.querySelectorAll('[data-grid-part="row"]').length).toBeLessThan(60);
    expect(lineRow(0, 330)).not.toBeNull();
    expect(lineRow(0, 0)).toBeNull();
  });
});

describe("an order that the user expands", () => {
  it("stays where it is, also at the end of the page after a row was added", async () => {
    const source = createInMemoryDataSource(createOrders(1000, 3));
    await draw(source);
    page.scrollTo(page.pageHeight());
    await act(async () => source.replaceRows(createOrders(1001, 3)));
    const top = topOf(orderRow(990));
    await pressOn(orderRow(990)!.querySelector('[data-grid-part="expand-chevron"]')!);
    expect(lineRow(990, 0)).not.toBeNull();
    expect(topOf(orderRow(990))).toBe(top);
  });
});

describe("rows that turn out taller than was thought", () => {
  it("do not move the rows in view when they come in above them", async () => {
    tallRows = Object.fromEntries(createOrders(1000).map(({ rowKey }) => [rowKey, Number(rowKey) % 5 ? 33 : 90]));
    tallRows["0"] = 33;
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(16_000);
    for (let step = 0; step < 20; step++) {
      const key = orderKeys().find((each) => topOf(orderRow(each!)) >= 0)!;
      const top = topOf(orderRow(key));
      page.scrollTo(page.scrollTop() - 400);
      expect(topOf(orderRow(key))).toBe(top + 400);
    }
  });

  it("do not move them when they are the lines of orders above, or of the order at the top of the view", async () => {
    tallRows = { line1: 80, line4: 60 };
    const orders = createOrders(1000).map((order, index) => ({
      ...order,
      childLevels: { lines: createLines(1 + (index % 7)) },
    }));
    await draw(createInMemoryDataSource(orders), { areDetailsExpandedByDefault: true });
    page.scrollTo(100_000);
    for (let step = 0; step < 30; step++) {
      const key = orderKeys().find((each) => topOf(orderRow(each!)) >= 0)!;
      const top = topOf(orderRow(key));
      page.scrollTo(page.scrollTop() - 130);
      expect(topOf(orderRow(key))).toBeCloseTo(top + 130, 5);
    }
  });

  it("do not move them when every order is expanded, and collapsed again", async () => {
    await draw(createInMemoryDataSource(createOrders(1000, 3)));
    page.scrollTo(16_530);
    for (const areExpanded of [true, false]) {
      await act(async () => void runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded }));
      expect(topOf(orderRow(500))).toBeCloseTo(0, 5);
      expect(lineRow(500, 0) !== null).toBe(areExpanded);
    }
  });

  it("do not move them when the user expands every order and then scrolls up", async () => {
    await draw(createInMemoryDataSource(createOrders(1000, 9)));
    page.scrollTo(16_530);
    await act(async () => void runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded: true }));
    for (let step = 0; step < 10; step++) {
      const key = orderKeys().find((each) => topOf(orderRow(each!)) >= 0)!;
      const top = topOf(orderRow(key));
      page.scrollTo(page.scrollTop() - 230);
      expect(topOf(orderRow(key))).toBeCloseTo(top + 230, 5);
    }
  });

  it("leave the page at its end when the user went there", async () => {
    tallRows = { "997": 300, "998": 300 };
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(page.pageHeight());
    expect(page.scrollTop()).toBe(page.pageHeight() - 800);
    expect(orderRow(999)).not.toBeNull();
  });
});

describe("rows that turn out shorter than was thought", () => {
  const createOrdersOf = (lineCountOf: (order: number) => number) =>
    createOrders(1200).map((order, index) => ({ ...order, childLevels: { lines: createLines(lineCountOf(index)) } }));
  /** How many px of the view are an empty block. */
  const emptyHeightInView = () =>
    [...container.querySelectorAll('[data-grid-part="spacer"]')]
      .map((block) => block.getBoundingClientRect())
      .reduce((sum, { top, bottom }) => sum + Math.max(0, Math.min(800, bottom) - Math.max(0, top)), 0);

  // The usual order is taken from the first ones. React stops with an error after 50 renders.
  it.each([
    ["orders without lines after orders of 60", (order: number) => (order < 40 ? 60 : 0)],
    ["orders of one line after orders of 200", (order: number) => (order < 40 ? 200 : 1)],
    ["orders of three lines after orders of nine", (order: number) => (order < 40 ? 9 : 3)],
    ["orders without lines around two of 2,000", (order: number) => (order % 600 ? 0 : 2000)],
  ])("fill the view after a few renders, in the middle and at the end: %s", async (_, lineCountOf) => {
    await draw(createInMemoryDataSource(createOrdersOf(lineCountOf)), { areDetailsExpandedByDefault: true });
    const dispatch = vi.spyOn(runtime, "dispatch");
    const goTo = (top: number) => {
      renderCount = 0;
      dispatch.mockClear();
      page.scrollTo(top);
      expect(emptyHeightInView()).toBeCloseTo(0, 5);
      expect(renderCount).toBeLessThan(15);
      const reports = dispatch.mock.calls.filter(
        ([input]) => input.do === "setMountedRows" && input.path === ordersPath,
      );
      expect(reports.length).toBeLessThan(4);
    };

    goTo(page.pageHeight() / 2);
    goTo(page.pageHeight());
    expect(page.scrollTop()).toBeCloseTo(page.pageHeight() - 800, 5);
    expect(orderRow(1199)).not.toBeNull();
    goTo(page.scrollTop() - 700);
  });
});

describe("a grid with lots under its lines", () => {
  it.each(["at once", "late"])("is as tall as all of its rows, when these come %s", async (when) => {
    const lots = createLines(3).map((lot) => ({ ...lot, levelName: "lots" }));
    const orders = createOrders(1000).map((order) => ({
      ...order,
      childLevels: { lines: createLines(6).map((line) => ({ ...line, childLevels: { lots } })) },
    }));
    const { orders: orderLevel, lines } = schema.levels;
    const inMemory = createInMemoryDataSource(orders);
    const late: DataSource = {
      ...inMemory,
      fetch: async (request, signal) => {
        const milliseconds = { orders: 0, lines: 10, lots: 20 }[LevelPath.levelName(request.path)];
        await new Promise((resolve) => setTimeout(resolve, milliseconds));
        return inMemory.fetch(request, signal);
      },
    };
    await draw(when === "late" ? late : inMemory, {
      schema: {
        rootLevelName: "orders",
        levels: {
          orders: orderLevel,
          lines: { ...lines, childLevels: ["lots"], columns },
          lots: { ...lines, name: "lots" },
        },
      },
      areDetailsExpandedByDefault: true,
    });
    for (let wait = 0; wait < 5; wait++) await act(() => new Promise((resolve) => setTimeout(resolve, 30)));

    const orderHeight = topOf(orderRow(1)) - topOf(orderRow(0));
    expect(orderHeight).toBeGreaterThan(24 * 31);
    expect(page.pageHeight() / orderHeight).toBeCloseTo(1000, 0);
  });
});

describe("a grid that is taken off the page", () => {
  it("does not hear of scrolls any more", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    act(() => root.render(null));
    const dispatch = vi.spyOn(runtime, "dispatch");
    page.scrollTo(16_530);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
