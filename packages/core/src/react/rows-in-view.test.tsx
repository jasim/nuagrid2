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
import { LevelPath, RowId } from "../core/shared";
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
  vi.unstubAllGlobals();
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
const rowIdOf = (order: number) => RowId.createForEntity(ordersPath, `${order}`);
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

/** The key of the order that `line` is under. */
const orderKeyOf = (line: Element) =>
  LevelPath.parent(RowId.levelPath(line.getAttribute("data-row-id") as never))!.parentRowKey;

/** How many px of the view are an empty block. */
const emptyHeightInView = () =>
  [...container.querySelectorAll('[data-grid-part="spacer"]')]
    .map((block) => block.getBoundingClientRect())
    .reduce((sum, { top, bottom }) => sum + Math.max(0, Math.min(800, bottom) - Math.max(0, top)), 0);

describe("orders of 60 lines, some of which wrap", () => {
  it("fill the view after a few renders, wherever the scrollbar is dragged", async () => {
    // A list that is mounted anew has guessed all of this. When it scrolled by what it had guessed wrong,
    // the fourth jump went to and fro between two orders until React stopped.
    page.remove();
    page = layOutPage({
      windowHeight: 800,
      rowHeightOf: (row) => {
        const rowKey = row.getAttribute("data-row-key")!;
        if (!rowKey.startsWith("line")) return 33;
        const line = Number(rowKey.slice("line".length));
        const mixed = (Number(orderKeyOf(row)) * 13 + line * line * 7) % 100;
        return mixed < 30 ? 20 + mixed * 7 : 31;
      },
    });
    await draw(createInMemoryDataSource(createOrders(400, 60)), { areDetailsExpandedByDefault: true });
    for (const place of [0.618, 0.236, 0.854, 0.472]) {
      renderCount = 0;
      page.scrollTo(place * page.pageHeight());
      expect(renderCount).toBeLessThan(20);
      expect(emptyHeightInView()).toBeCloseTo(0, 5);
    }
  });
});

describe("a view that takes very many renders to fill", () => {
  it("is filled over some frames, and React does not stop", async () => {
    const nextFrame: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => nextFrame.push(callback));
    // Every order not seen yet is taken to be as tall as the first one, so each render adds only a few of the many in view.
    const windowHeight = 18_000;
    page.remove();
    page = layOutPage({
      windowHeight,
      rowHeightOf: (row) => (row.getAttribute("data-row-key") === "0" ? windowHeight : 33),
    });
    await draw(createInMemoryDataSource(createOrders(2000)));
    const emptyFrom = () => topOf([...container.querySelectorAll('[data-grid-part="spacer"]')].at(-1)!);
    page.scrollTo(page.pageHeight() / 2);
    expect(emptyFrom()).toBeLessThan(windowHeight);

    let frameCount = 0;
    for (; nextFrame.length > 0; frameCount++) act(() => nextFrame.shift()!(0));
    expect(emptyFrom()).toBeGreaterThanOrEqual(windowHeight);
    expect(frameCount).toBeLessThan(5);
  }, 20_000);
});

describe("rows that turn out shorter than was thought", () => {
  const createOrdersOf = (lineCountOf: (order: number) => number) =>
    createOrders(1200).map((order, index) => ({ ...order, childLevels: { lines: createLines(lineCountOf(index)) } }));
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

/** Sends a key to the cursor's cell. No scroll event follows it, so what is seen is what the key did by itself. */
const press = (key: string, options: KeyboardEventInit = {}) =>
  act(async () => {
    const target = document.activeElement!;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
const cursorRow = () => container.querySelector('[data-cursor="true"]')!.closest('[data-grid-part="row"]')!;
/** What is under the header, which stays at the top of the page. */
const VIEW = { top: 30, bottom: 800 };
const isInView = (row: Element) =>
  topOf(row) >= VIEW.top - 0.01 && row.getBoundingClientRect().bottom <= VIEW.bottom + 0.01;
const orderNumber = (row: Element) => Number(row.getAttribute("data-row-key"));

describe("the cursor in a list that is scrolled far away", () => {
  it.each([
    ["ArrowDown", 101],
    ["ArrowUp", 99],
  ])("comes into view among its neighbours by %s", async (key, order) => {
    await draw(createInMemoryDataSource(createOrders(1000, 3)), { areDetailsExpandedByDefault: true });
    page.scrollTo(page.pageHeight() / 10);
    const start = customerCell(orderRow(100));
    await pressOn(start);
    start.focus();
    page.scrollTo(100_000);
    expect(orderRow(105)).toBeNull();

    await press(key);
    if (key === "ArrowUp") expect(cursorRow()).toBe(lineRow(99, 2));
    else expect(cursorRow()).toBe(lineRow(100, 0));
    expect(isInView(cursorRow())).toBe(true);
    // The rows around it are there before the scroll event, so another key at once finds them.
    expect(orderRow(order - 1)).not.toBeNull();
    expect(orderRow(order + 1)).not.toBeNull();
    expect(emptyHeightInView()).toBeCloseTo(0, 5);
  });

  it("goes to the last order, which is shown with its lines, and to the first row", async () => {
    // The orders at the end are taller than was thought, which is known only once they are mounted.
    const orders = createOrders(1000).map((order, index) => ({
      ...order,
      childLevels: { lines: createLines(index > 900 ? 12 : 3) },
    }));
    await draw(createInMemoryDataSource(orders), { areDetailsExpandedByDefault: true });
    await pressOn(customerCell(orderRow(1)));
    customerCell(orderRow(1)).focus();

    renderCount = 0;
    await press("End", { ctrlKey: true });
    expect(renderCount).toBeLessThan(15);
    expect(orderNumber(cursorRow())).toBe(999);
    expect(isInView(cursorRow())).toBe(true);
    expect(emptyHeightInView()).toBeCloseTo(0, 5);
    expect(isInView(lineRow(999, 11)!)).toBe(true);
    page.scrollTo(page.scrollTop());
    expect(isInView(cursorRow())).toBe(true);
    // Its lines came with it, so the last row is now the last of these.
    await press("End", { ctrlKey: true });
    expect(cursorRow()).toBe(lineRow(999, 11));
    expect(isInView(cursorRow())).toBe(true);

    await press("Home", { ctrlKey: true });
    expect(cursorRow()).toBe(orderRow(0));
    expect(page.scrollTop()).toBe(0);
  });

  it("comes to the first row from the end of a list whose last orders are much shorter", async () => {
    tallRows = Object.fromEntries(createLines(60).map(({ rowKey }) => [rowKey, 62]));
    const orders = createOrders(600).map((order, index) => ({
      ...order,
      childLevels: { lines: createLines(index < 40 ? 60 : 0) },
    }));
    await draw(createInMemoryDataSource(orders), { areDetailsExpandedByDefault: true });
    await pressOn(customerCell(orderRow(0)));
    customerCell(orderRow(0)).focus();
    await press("End", { ctrlKey: true });
    page.scrollTo(page.scrollTop());

    renderCount = 0;
    await press("Home", { ctrlKey: true });
    expect(renderCount).toBeLessThan(25);
    expect(cursorRow()).toBe(orderRow(0));
    expect(page.scrollTop()).toBe(0);
  });

  it("stays in view when the height of a row above it changes in the same render", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(16_530);
    await pressOn(customerCell(orderRow(520)));
    customerCell(orderRow(520)).focus();
    tallRows["497"] = 133;
    tallRows["515"] = 73;
    await act(async () => void runtime.dispatch({ do: "moveCursor", to: { rowId: rowIdOf(531), colId: "customer" } }));
    expect(orderNumber(cursorRow())).toBe(531);
    expect(isInView(cursorRow())).toBe(true);
  });
});

describe("Page Down and Page Up", () => {
  /** The keys of all rows in order, and where each starts and ends, reckoned from the data alone. */
  function placesOf(lineCounts: readonly number[]) {
    const places: { row: string; top: number; bottom: number }[] = [];
    let top = 0;
    const put = (row: string, height: number) => places.push({ row, top, bottom: (top += height) });
    lineCounts.forEach((lineCount, order) => {
      put(`${order}`, 33);
      if (lineCount > 0) top += 20 + 30;
      for (let line = 0; line < lineCount; line++) put(`${order}/line${line}`, 31);
    });
    return places;
  }
  const nameOf = (row: Element) => {
    const { parentRowKey } = LevelPath.parent(RowId.levelPath(row.getAttribute("data-row-id") as never)) ?? {};
    const rowKey = row.getAttribute("data-row-key");
    return parentRowKey === undefined ? rowKey : `${parentRowKey}/${rowKey}`;
  };

  it.each([
    ["without lines", () => 0],
    ["of nine lines", () => 9],
    ["of 40 lines", () => 40],
    ["of 0 to 22 lines", (order: number) => (order * 7) % 23],
    ["of nine lines and then none", (order: number) => (order < 30 ? 9 : 0)],
  ])("go to the last row that is whole in the next view: orders %s", async (_, lineCountOf) => {
    const lineCounts = Array.from({ length: 1000 }, (_, order) => lineCountOf(order));
    const orders = createOrders(1000).map((order, index) => ({
      ...order,
      childLevels: { lines: createLines(lineCounts[index]) },
    }));
    const places = placesOf(lineCounts);
    await draw(createInMemoryDataSource(orders), { areDetailsExpandedByDefault: true });
    await pressOn(customerCell(orderRow(3)));
    customerCell(orderRow(3)).focus();

    let expected = places.findIndex(({ row }) => row === "3");
    const pressAndCompare = async (key: string) => {
      renderCount = 0;
      await press(key);
      const before = places[expected];
      expected =
        key === "PageDown"
          ? places.filter(({ bottom }) => bottom - before.bottom <= 770).length - 1
          : places.findIndex(({ top }) => before.top - top <= 770);
      expect(nameOf(cursorRow())).toBe(places[expected].row);
      expect(isInView(cursorRow())).toBe(true);
      expect(emptyHeightInView()).toBeCloseTo(0, 5);
      expect(renderCount).toBeLessThan(20);
    };
    for (let time = 0; time < 12; time++) await pressAndCompare("PageDown");
    while (expected > 0) await pressAndCompare("PageUp");
    expect(page.scrollTop()).toBe(0);

    // Again near the end, where the page is too short to put the cursor's row at the top of the view.
    page.scrollTo(page.pageHeight());
    const start = customerCell(orderRow(orderKeys()[0]!));
    await pressOn(start);
    start.focus();
    expected = places.findIndex(({ row }) => row === nameOf(cursorRow()));
    for (let time = 0; time < 6; time++) await pressAndCompare("PageDown");
    for (let time = 0; time < 6; time++) await pressAndCompare("PageUp");
  });

  it("go a whole view also where the page was too short for it until the last orders were measured", async () => {
    const orders = createOrders(1000).map((order, index) => ({
      ...order,
      childLevels: { lines: createLines(index > 995 ? 60 : 0) },
    }));
    await draw(createInMemoryDataSource(orders), { areDetailsExpandedByDefault: true });
    const to = { rowId: rowIdOf(995), colId: "customer" };
    await act(async () => void runtime.dispatch({ do: "moveCursor", to, scroll: "keep" }));
    await press("PageDown");
    // Order 996 and its heading are 83 px, and 22 lines of 31 px fit in the other 687 px.
    expect(cursorRow()).toBe(lineRow(996, 21));
    expect(isInView(cursorRow())).toBe(true);
  });

  it("do not scroll when the row they lead to is in view already, nor when they lead nowhere", async () => {
    await draw(createInMemoryDataSource(createOrders(40)));
    const restOfPage = document.createElement("div");
    restOfPage.style.minHeight = "2000px";
    container.append(restOfPage);
    const top = 700;
    page.scrollTo(top);
    await pressOn(customerCell(orderRow(35)));
    customerCell(orderRow(35)).focus();
    for (let time = 0; time < 2; time++) {
      await press("PageDown");
      expect(orderNumber(cursorRow())).toBe(39);
      expect(page.scrollTop()).toBe(top);
    }
  });

  it("leave no empty strip where the user had scrolled away from the last row", async () => {
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(page.pageHeight());
    await pressOn(customerCell(orderRow(999)));
    customerCell(orderRow(999)).focus();
    page.scrollTo(16_530);
    await press("PageDown");
    expect(page.scrollTop()).toBe(16_530);
    expect(emptyHeightInView()).toBeCloseTo(0, 5);
  });

  it("pass orders whose lines are still loading, and end in view", async () => {
    const orders = createInMemoryDataSource(createOrders(1000, 9));
    const source: DataSource = {
      ...orders,
      fetch: (request, signal) =>
        LevelPath.parent(request.path) ? new Promise(() => {}) : orders.fetch(request, signal),
    };
    await draw(source, { areDetailsExpandedByDefault: true });
    await pressOn(customerCell(orderRow(0)));
    customerCell(orderRow(0)).focus();
    for (let time = 0, order = 0; time < 4; time++) {
      await press("PageDown");
      expect(orderNumber(cursorRow())).toBeGreaterThan(order);
      expect(isInView(cursorRow())).toBe(true);
      order = orderNumber(cursorRow());
    }
  });
});

describe("a grid with lots under its lines", () => {
  it.each(["at once", "late"])(
    "is as tall as all of its rows, when these come %s",
    async (when) => {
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
    },
    20_000,
  );
});

describe("a grid on a page whose body scrolls and not the window", () => {
  it("holds the rows in view still, and goes a whole view by Page Down", async () => {
    page.remove();
    const rowHeightOf = (row: Element) => (Number(row.getAttribute("data-row-key")) % 5 === 1 ? 90 : 33);
    page = layOutPage({ windowHeight: 800, rowHeightOf, isBodyScrollBox: true });
    await draw(createInMemoryDataSource(createOrders(1000)));
    page.scrollTo(16_000);
    for (let step = 0; step < 5; step++) {
      const key = orderKeys().find((each) => topOf(orderRow(each!)) >= 0)!;
      const top = topOf(orderRow(key));
      page.scrollTo(page.scrollTop() - 400);
      expect(topOf(orderRow(key))).toBeCloseTo(top + 400, 5);
    }

    page.scrollTo(0);
    await pressOn(customerCell(orderRow(0)));
    customerCell(orderRow(0)).focus();
    for (const order of [16, 34]) {
      await press("PageDown");
      expect(orderNumber(cursorRow())).toBe(order);
      expect(isInView(cursorRow())).toBe(true);
    }
  });
});

describe("a list that is taller than a browser can draw", () => {
  // 33,000,000 px. No order is 330 px tall by itself, but the heights are the page's to say.
  const ORDER_COUNT = 100_000;
  const orders = createOrders(ORDER_COUNT);
  const drawTall = async () => {
    page.remove();
    page = layOutPage({ windowHeight: 800, rowHeightOf: () => 330 });
    await draw(createInMemoryDataSource(orders));
  };
  /** How far down the list the top of the view is, by a row in it. */
  const offsetInView = () => {
    const row = orderKeys().find((key) => Math.abs(topOf(orderRow(key!))) < 800)!;
    return Number(row) * 330 - topOf(orderRow(row));
  };
  const focusOrderInView = async () => {
    const key = orderKeys().find((each) => topOf(orderRow(each!)) >= 30)!;
    await pressOn(customerCell(orderRow(key)));
    customerCell(orderRow(key)).focus();
    return Number(key);
  };

  it("is drawn 6,000,000 px tall, and shows both ends and the middle where the scrollbar has them", async () => {
    await drawTall();
    expect(page.pageHeight()).toBeCloseTo(6_000_030, 3);
    page.scrollTo((page.pageHeight() - 800) / 2);
    expect(Math.abs(offsetInView() + 400 - 16_500_000)).toBeLessThan(330);
    page.scrollTo(page.pageHeight());
    expect(orderRow(ORDER_COUNT - 1)!.getBoundingClientRect().bottom).toBeCloseTo(800, 3);
    page.scrollTo(0);
    expect(topOf(orderRow(0))).toBe(30);
    expect(emptyHeightInView()).toBeCloseTo(0, 3);
  });

  it("shows the lines of the cursor's order when the user drags away from it and back", async () => {
    page.remove();
    page = layOutPage({ windowHeight: 800, rowHeightOf: () => 330 });
    await draw(createInMemoryDataSource(createOrders(5000, 9)), { areDetailsExpandedByDefault: true });
    page.scrollTo(3000);
    await pressOn(customerCell(orderRow(1)));
    for (const place of [page.pageHeight(), 3000, 3_000_000, 3000]) {
      page.scrollTo(place);
      expect(emptyHeightInView()).toBeCloseTo(0, 3);
    }
    expect(lineRow(0, 8)).not.toBeNull();
    expect(lineRow(1, 0)).not.toBeNull();
  });

  it("shows the cursor and both ends where each order is itself taller than a part of the list as drawn", async () => {
    const lineCount = 40_000;
    await draw(createInMemoryDataSource(createOrders(10, lineCount)), { areDetailsExpandedByDefault: true });
    await pressOn(customerCell(lineRow(0, 1)));
    customerCell(lineRow(0, 1)).focus();
    page.scrollTo(page.pageHeight());
    expect(isInView(lineRow(9, lineCount - 1)!)).toBe(true);
    await press("ArrowDown");
    expect(cursorRow()).toBe(lineRow(0, 2));
    expect(isInView(cursorRow())).toBe(true);
    page.scrollTo(page.scrollTop());
    expect(isInView(cursorRow())).toBe(true);
    expect(emptyHeightInView()).toBeCloseTo(0, 3);
  });

  it("moves as far as the wheel does, in the middle and near both ends", async () => {
    await drawTall();
    for (const place of [0, 99_800, 130_000, 3_000_000, 5_900_200, 5_990_000]) {
      page.scrollTo(place);
      for (const step of [500, 500, 2000, -500, -500, -2000]) {
        const before = offsetInView();
        page.scrollTo(page.scrollTop() + step);
        expect(offsetInView()).toBeCloseTo(before + step, 3);
        expect(emptyHeightInView()).toBeCloseTo(0, 3);
      }
    }
  });

  it("does not jump, and comes to its first row, when the user goes there from far down by the wheel alone", async () => {
    await drawTall();
    page.scrollTo(250_000);
    let offset = offsetInView();
    expect(offset).toBeGreaterThan(800_000);
    for (; offset > 0; offset = Math.max(0, offset - 7000)) {
      expect(offsetInView()).toBeCloseTo(offset, 1);
      page.scrollTo(page.scrollTop() - 7000);
    }
    expect(page.scrollTop()).toBe(0);
    expect(orderKeys()[0]).toBe("0");
  }, 20_000);

  it("shows the cursor whole wherever a key leads, and the box at the row's share", async () => {
    await drawTall();
    await focusOrderInView();
    const pressAndSee = async (key: string, order: number, options?: KeyboardEventInit) => {
      await press(key, options);
      expect(orderNumber(cursorRow())).toBe(order);
      expect(isInView(cursorRow())).toBe(true);
      page.scrollTo(page.scrollTop());
      expect(isInView(cursorRow())).toBe(true);
      expect(emptyHeightInView()).toBeCloseTo(0, 3);
    };
    await pressAndSee("End", ORDER_COUNT - 1, { ctrlKey: true });
    expect(page.scrollTop()).toBeCloseTo(page.pageHeight() - 800, 3);
    await pressAndSee("ArrowUp", ORDER_COUNT - 2);
    await pressAndSee("PageUp", ORDER_COUNT - 4);
    await pressAndSee("Home", 0, { ctrlKey: true });
    expect(page.scrollTop()).toBe(0);

    // From the middle to the cursor, which was left near the start, and which is drawn at the top of the list meanwhile.
    page.scrollTo(3_000_000);
    const middle = await focusOrderInView();
    for (const [place, key, order] of [
      [0, "ArrowDown", middle + 1],
      [page.pageHeight(), "ArrowUp", middle],
      [600_000, "PageDown", middle + 2],
      [page.pageHeight(), "PageUp", middle],
    ] as const) {
      const row = cursorRow();
      page.scrollTo(place);
      expect(cursorRow()).toBe(row);
      expect(row.contains(document.activeElement)).toBe(true);
      await pressAndSee(key, order);
      expect(Math.abs(page.scrollTop() - 3_000_000)).toBeLessThan(10_000);
    }
  });

  it("shows the cursor when the user goes on typing in its editor after dragging away", async () => {
    await drawTall();
    page.scrollTo(3_000_000);
    await focusOrderInView();
    await press("Enter");
    const row = cursorRow();
    const input = container.querySelector('[data-grid-part="editor-overlay"] input')!;
    page.scrollTo(1_000_000);
    expect(isInView(row)).toBe(false);
    await press("a");
    expect(document.activeElement).toBe(input);
    expect(cursorRow()).toBe(row);
    expect(isInView(row)).toBe(true);
    expect(emptyHeightInView()).toBeCloseTo(0, 3);
  });

  it("goes on by its share when the user has zoomed in and drags slowly", async () => {
    vi.stubGlobal("devicePixelRatio", 1.25);
    await drawTall();
    page.scrollTo(3_000_000);
    const offset = offsetInView();
    // The thumb moves by one pixel of the screen, which is 0.8 px of the page.
    page.scrollTo(3_000_000 + 6100);
    expect(offsetInView() - offset).toBeGreaterThan(5 * 6100);
  });

  it("moves as far as the wheel does where an order without lines comes in and the page is short until it is measured", async () => {
    const [lineCount, orderHeight] = [12_000, 33 + 50 + 12_000 * 31];
    const orders = createOrders(41, lineCount).map((order, index) => (index === 39 ? createOrders(40)[39] : order));
    await draw(createInMemoryDataSource(orders), { areDetailsExpandedByDefault: true });
    page.scrollTo(page.pageHeight());
    page.scrollTo(3_000_000);
    // Order 38 is in view, and order 39 is to come after about 30,000 px.
    page.scrollTo(5_628_600);
    expect(orderRow(39)).toBeNull();
    const topBefore = topOf(orderRow(38)) + orderHeight;
    let distance = 0;
    for (; orderRow(39) === null; distance += 500) page.scrollTo(page.scrollTop() + 500);
    page.scrollTo(page.scrollTop());
    expect(topOf(orderRow(39))).toBeCloseTo(topBefore - distance, 1);
  });

  it("comes to its first row by the wheel also through an order that is taller than the ends of the box", async () => {
    // Each order is 124,083 px tall, so for the last 120,000 px no other order comes in.
    await draw(createInMemoryDataSource(createOrders(100, 4000)), { areDetailsExpandedByDefault: true });
    page.scrollTo(page.pageHeight());
    page.scrollTo(232_035);
    for (let step = 0; step < 60; step++) page.scrollTo(page.scrollTop() - 7000);
    expect(topOf(orderRow(0))).toBe(30);
  });

  it("goes to the cursor by a key where it is drawn near the view and is far from it in the list", async () => {
    // Each order is 124,083 px tall. The cursor's order is drawn at the top of the list, and its last line just above the view.
    const [lineCount, orderHeight] = [4000, 33 + 50 + 4000 * 31];
    await draw(createInMemoryDataSource(createOrders(100, lineCount)), { areDetailsExpandedByDefault: true });
    page.scrollTo(page.pageHeight());
    page.scrollTo(119_000);
    page.scrollTo(orderHeight - 400);
    const line = lineRow(0, lineCount - 1);
    await pressOn(customerCell(line));
    customerCell(line).focus();
    page.scrollTo(232_035);
    while (page.scrollTop() > orderHeight - 400) page.scrollTo(Math.max(orderHeight - 400, page.scrollTop() - 7000));
    await press("ArrowUp");
    page.scrollTo(page.scrollTop());
    expect(cursorRow()).toBe(lineRow(0, lineCount - 2));
    expect(isInView(cursorRow())).toBe(true);
    expect(emptyHeightInView()).toBeCloseTo(0, 3);
  });

  it("stays where the user dragged it when a page key leads nowhere", async () => {
    await drawTall();
    await focusOrderInView();
    for (const [end, key] of [
      ["End", "PageDown"],
      ["Home", "PageUp"],
    ] as const) {
      await press(end, { ctrlKey: true });
      const row = cursorRow();
      page.scrollTo(3_000_000);
      const offset = offsetInView();
      await press(key);
      expect(cursorRow()).toBe(row);
      expect(offsetInView()).toBeCloseTo(offset, 3);
      expect(emptyHeightInView()).toBeCloseTo(0, 3);
    }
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
