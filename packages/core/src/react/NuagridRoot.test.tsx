// @vitest-environment happy-dom
import { Activity, StrictMode, act, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GridRuntimeProvider,
  NuagridRoot,
  createGridRuntime,
  currency,
  identifier,
  createInMemoryDataSource,
  number,
  text,
  topics,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  addExpansionControl,
  pathEdgesOf,
  type CellRenderProps,
  type ColumnSchema,
  type CommitResult,
  type DataSource,
  type ReactGridRuntime,
  type GridRuntimeOptions,
  type GridSchema,
  type InMemoryDataSource,
  type KeyInterceptor,
  type LevelRow,
  type Topic,
  type RowNode,
  rowReferencesBetween,
} from "./index";
import { LevelPath, RowId } from "../core/shared";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Makes the real transition throw once, as a bug in it would.
const bug = vi.hoisted(() => ({ isThrowingNext: false }));
vi.mock("../core/transition", async (importOriginal) => {
  const core = await importOriginal<typeof import("../core/transition")>();
  const transition: typeof core.transition = (state, input) => {
    if (!bug.isThrowingNext) return core.transition(state, input);
    bug.isThrowingNext = false;
    throw new Error("a bug");
  };
  return { ...core, transition };
});

// Watches the real runtimes: which are live, and whether a grid was still on
// the page when its runtime was disposed.
const runtimes = vi.hoisted(() => ({
  live: new Set<{ dispose: () => void }>(),
  disposedWhileMountedCount: 0,
}));
vi.mock("../shell", async (importOriginal) => {
  const shell = await importOriginal<typeof import("../shell")>();
  const createGridRuntime: typeof shell.createGridRuntime = (options) => {
    const made = shell.createGridRuntime(options);
    const runtime: typeof made = {
      ...made,
      dispose() {
        runtimes.live.delete(runtime);
        if (document.querySelector('[data-testid="grid"]')) runtimes.disposedWhileMountedCount++;
        made.dispose();
      },
    };
    runtimes.live.add(runtime);
    return runtime;
  };
  return { ...shell, createGridRuntime };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  runtimes.disposedWhileMountedCount = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const ordersPath = LevelPath.root("orders");

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [
        addExpansionControl(identifier({ id: "number", name: "Order", width: { minimum: 132, maximum: 148 } })),
        text({ id: "customer", name: "Customer", width: { minimum: 200 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { minimum: 120, maximum: 136 } }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "sku", name: "SKU", width: { minimum: 124, maximum: 136 } }),
        text({ id: "item", name: "Line item", width: { minimum: 236, maximum: 308 } }),
        number({ id: "qty", name: "Qty", width: { minimum: 76, maximum: 88 } }),
      ],
    },
  },
};

const data: RowNode[] = [
  {
    rowKey: "1001",
    levelName: "orders",
    values: { number: "SO-1001", customer: "Northwind Cafe", total: 529 },
    childLevels: {
      lines: [
        { rowKey: "a", levelName: "lines", values: { sku: "BEAN-GUJI", item: "Ethiopia Guji, 1 kg", qty: 6 } },
        { rowKey: "b", levelName: "lines", values: { sku: "BEAN-HUI", item: "Colombia Huila, 1 kg", qty: 4 } },
      ],
    },
  },
];

/** A page that makes a grid's runtime from its props, once, and draws it. */
function OwnedGrid(options: GridRuntimeOptions<GridSchema>) {
  const runtime = useOwnedGridRuntime(() => createGridRuntime(options));
  if (!runtime) return null;
  return (
    <GridRuntimeProvider runtime={runtime}>
      <NuagridRoot />
    </GridRuntimeProvider>
  );
}

const chevron = () => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')!;
/** The primary mouse button going down on `element`, as the grid's one mouse handler hears it. */
const pressOn = (element: Element | null) =>
  act(() => element!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
const lineLevelCount = () => document.querySelectorAll('[data-grid-level="lines"]').length;
const alert = () => document.querySelector('[role="alert"]');

describe("awaiting refetchImmediate", () => {
  const environment = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean };
  afterEach(() => {
    environment.IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("goes on once the new rows are on the page", async () => {
    let customer = "Northwind Cafe";
    const dataSource: DataSource = {
      fetch: async () => ({ nodes: [{ ...data[0], values: { ...data[0].values, customer } }] }),
    };
    const runtime = createGridRuntime({ schema, dataSource });
    await runtime.whenIdle();
    act(() =>
      root.render(
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>,
      ),
    );
    expect(container.textContent).toContain("Northwind Cafe");

    environment.IS_REACT_ACT_ENVIRONMENT = false; // React draws when it does on a page, and not when a test says.
    customer = "Contoso";
    expect(await runtime.refetchImmediate(ordersPath)).toEqual({ ok: true, outcome: "ready" });
    expect(container.textContent).toContain("Contoso");
    runtime.dispose();
  });
});

describe("Plain React Grid renderer", () => {
  it("renders root and nested levels using column presets", () => {
    act(() =>
      root.render(
        <OwnedGrid schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />,
      ),
    );

    const rootGrid = document.querySelector('[data-testid="grid"]');
    expect(rootGrid).not.toBeNull();
    expect(rootGrid?.textContent).toContain("SO-1001");
    expect(rootGrid?.textContent).toContain("Northwind Cafe");
    expect(rootGrid?.textContent).toContain("BEAN-GUJI");
    expect(rootGrid?.textContent).toContain("Colombia Huila, 1 kg");
  });

  it("gives each level the tracks and width limits of its own columns", () => {
    act(() =>
      root.render(
        <OwnedGrid schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />,
      ),
    );
    const widthsOf = (levelName: string) => {
      const { style } = document.querySelector<HTMLElement>(`[data-grid-level="${levelName}"]`)!;
      return ["template-columns", "minimum-width", "maximum-width"].map((name) =>
        style.getPropertyValue(`--nua-grid-${name}`),
      );
    };

    expect(widthsOf("orders")).toEqual([
      "minmax(132px, 148px) minmax(200px, 1fr) minmax(120px, 136px)",
      "452px",
      "none",
    ]);
    // The lines all have a ceiling, so their level must not take the "none" of the level above.
    expect(widthsOf("lines")).toEqual([
      "minmax(124px, 136px) minmax(236px, 308px) minmax(76px, 88px)",
      "436px",
      "532px",
    ]);
  });

  it("toggles nested child rows via the expansion chevron", () => {
    act(() =>
      root.render(
        <OwnedGrid schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />,
      ),
    );

    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
    const chevron = document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]');
    expect(chevron).not.toBeNull();

    pressOn(chevron);
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);

    pressOn(chevron);
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
  });

  it("draws the header of a grid without rows, and nothing for a child level without rows", () => {
    const source = createInMemoryDataSource([]);
    act(() => root.render(<OwnedGrid schema={schema} dataSource={source} areDetailsExpandedByDefault />));
    expect(document.querySelector('[data-testid="grid"]')?.textContent).toContain("Customer");

    act(() => source.replaceRows([{ ...data[0], childLevels: { lines: [] } }]));
    expect(container.textContent).toContain("Northwind Cafe");
    expect(document.querySelector('[data-grid-part="details-level"]')).toBeNull();
  });

  it("still toggles rows under StrictMode", () => {
    act(() =>
      root.render(
        <StrictMode>
          <OwnedGrid schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />
        </StrictMode>,
      ),
    );
    pressOn(document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]'));
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);
  });

  it("draws rows that replace others and keeps collapsed rows collapsed", () => {
    const source = createInMemoryDataSource(data);
    act(() => root.render(<OwnedGrid schema={schema} dataSource={source} areDetailsExpandedByDefault />));
    pressOn(document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]'));

    const renamed = { ...data[0], values: { ...data[0].values, customer: "Contoso" } };
    const added: RowNode = { rowKey: "1002", levelName: "orders", values: { number: "SO-1002" } };
    act(() => source.replaceRows([renamed, added]));

    const rows = [...document.querySelectorAll('[data-grid-part="row"]')].map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Contoso");
    expect(rows[1]).toContain("SO-1002");
  });

  it("never draws a new schema's columns over the old data", () => {
    const people: GridSchema = {
      rootLevelName: "people",
      levels: {
        people: {
          name: "people",
          rowHeaderColumn: "none",
          childLevels: [],
          options: {},
          columns: [
            {
              id: "tags",
              name: "Tags",
              // Throws on a row that has no tags, as every order row would.
              renderCell: ({ value }) => (value as string[]).join(", "),
            },
          ],
        },
      },
    };
    act(() =>
      root.render(
        <OwnedGrid
          key="orders"
          schema={schema}
          dataSource={createInMemoryDataSource(data)}
          areDetailsExpandedByDefault
        />,
      ),
    );
    act(() =>
      root.render(
        <OwnedGrid
          key="people"
          schema={people}
          dataSource={createInMemoryDataSource([
            { rowKey: "p1", levelName: "people", values: { tags: ["admin", "staff"] } },
          ])}
        />,
      ),
    );

    const grid = document.querySelector('[data-testid="grid"]');
    expect(grid?.getAttribute("data-grid-level")).toBe("people");
    expect(grid?.textContent).toContain("admin, staff");
    expect(grid?.textContent).not.toContain("SO-1001");
  });

  it("keeps its runtime and expanded rows when it is given another schema or data source", () => {
    const grid = () => (
      <OwnedGrid
        schema={{ ...schema }}
        dataSource={createInMemoryDataSource([...data])}
        areDetailsExpandedByDefault={false}
      />
    );
    act(() => root.render(grid()));
    pressOn(chevron());
    const [runtime] = runtimes.live;

    act(() => root.render(grid()));
    expect([...runtimes.live]).toEqual([runtime]);
    expect(lineLevelCount()).toBe(1);
  });

  it("starts a fresh grid for a new key, and disposes the old runtime", () => {
    const grid = (key: string) => (
      <OwnedGrid key={key} schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />
    );
    act(() => root.render(grid("a")));
    pressOn(document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]'));
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);
    const [old] = runtimes.live as Set<ReactGridRuntime>;

    act(() => root.render(grid("b")));
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
    expect(runtimes.live.size).toBe(1);
    expect(runtimes.live.has(old)).toBe(false);
  });

  it("keeps one live runtime while mounted and none after, and never draws a disposed one", () => {
    const strictGrid = (key: string) => (
      <StrictMode>
        <OwnedGrid key={key} schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />
      </StrictMode>
    );
    act(() => root.render(strictGrid("a")));
    expect(runtimes.live.size).toBe(1);

    act(() => root.render(strictGrid("b")));
    expect(runtimes.live.size).toBe(1);

    act(() => root.render(null));
    expect(runtimes.live.size).toBe(0);
    expect(runtimes.disposedWhileMountedCount).toBe(0);
  });

  it("replaces a faulted grid with an error, and survives new rows after it", () => {
    const source = createInMemoryDataSource(data);
    act(() => root.render(<OwnedGrid schema={schema} dataSource={source} areDetailsExpandedByDefault />));
    const [runtime] = runtimes.live as Set<ReactGridRuntime>;
    bug.isThrowingNext = true;
    vi.stubGlobal("reportError", () => {});
    act(() => {
      expect(() => runtime.dispatch({ do: "refetchWhenShown", path: ordersPath })).toThrow("a bug");
    });
    expect(document.querySelector('[data-testid="grid"]')).toBeNull();
    expect(alert()).not.toBeNull();

    act(() => source.replaceRows([...data]));
    expect(alert()).not.toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("rows that did not change", () => {
  const cellRenderCalls: string[] = [];
  const counted = (column: ColumnSchema): ColumnSchema => ({
    ...column,
    renderCell: (props) => {
      cellRenderCalls.push(`${RowId.rowKey(props.row.id)}.${column.id}`);
      return column.renderCell(props);
    },
  });
  const countedSchema: GridSchema = {
    ...schema,
    levels: Object.fromEntries(
      Object.entries(schema.levels).map(([name, level]) => [name, { ...level, columns: level.columns.map(counted) }]),
    ),
  };
  const orders: RowNode[] = Array.from({ length: 100 }, (_, index) => ({
    ...data[0],
    rowKey: `o${index}`,
    values: { number: `SO-${index}`, customer: "Northwind Cafe", total: index },
  }));
  let source: InMemoryDataSource;

  beforeEach(() => {
    source = createInMemoryDataSource(orders);
    act(() => root.render(<OwnedGrid schema={countedSchema} dataSource={source} areDetailsExpandedByDefault />));
    expect(cellRenderCalls).toHaveLength(100 * 3 + 200 * 3);
    cellRenderCalls.length = 0;
  });
  afterEach(() => {
    cellRenderCalls.length = 0;
  });

  it("are not drawn again for a new array of the same nodes", () => {
    act(() => source.replaceRows([...orders]));
    expect(cellRenderCalls).toEqual([]);
  });

  it("are not drawn again when one row among them changes", () => {
    const changed = { ...orders[42], values: { ...orders[42].values, customer: "Contoso" } };
    act(() => source.replaceRows(orders.map((order) => (order === orders[42] ? changed : order))));
    expect(cellRenderCalls).toEqual(["o42.number", "o42.customer", "o42.total"]);
    expect(container.textContent).toContain("Contoso");
  });

  it("are not drawn again when a row is added among them", () => {
    const added: RowNode = {
      levelName: "orders",
      rowKey: "new",
      values: { number: "SO-new", customer: "Contoso", total: 0 },
    };
    act(() => source.replaceRows([...orders.slice(0, 50), added, ...orders.slice(50)]));
    expect(cellRenderCalls).toEqual(["new.number", "new.customer", "new.total"]);
    expect(container.textContent).toContain("SO-new");
  });
});

describe("a cell with a write that is not saved", () => {
  const customerCell = () => container.querySelector<HTMLElement>('[data-grid-part="cell"][data-col-id="customer"]')!;
  /** The customer column, with buttons for a failed write, as a host may draw them. */
  function CustomerCell({ value, writeState, writeId, path }: CellRenderProps) {
    const runtime = useGridRuntime();
    return (
      <>
        {String(value)}
        {writeId !== undefined && writeState?.status !== "saving" ? (
          <>
            <button onClick={() => runtime.retryWrite(path, writeId)}>Retry</button>
            <button onClick={() => runtime.cancelWrite(path, writeId)}>Cancel edit</button>
          </>
        ) : null}
      </>
    );
  }
  const columns = schema.levels.orders.columns.map((column) =>
    column.id === "customer"
      ? { ...column, renderCell: (props: CellRenderProps) => <CustomerCell {...props} /> }
      : column,
  );
  const gridSchema: GridSchema = {
    ...schema,
    levels: { ...schema.levels, orders: { ...schema.levels.orders, columns } },
  };
  const click = (label: string) =>
    act(async () => [...customerCell().querySelectorAll("button")].find((each) => each.textContent === label)!.click());

  it("is marked while it is saved and when that failed, says why, and is retried or cancelled from the cell", async () => {
    let answer: (result: CommitResult) => void;
    const commit: DataSource["commit"] = () => new Promise((resolve) => (answer = (result) => resolve([result])));
    const runtime = createGridRuntime({
      schema: gridSchema,
      dataSource: { ...createInMemoryDataSource(data), commit },
    });
    act(() =>
      root.render(
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>,
      ),
    );
    const customerCellContents = () => [
      customerCell().dataset.cellStatus,
      customerCell().firstElementChild!.firstChild!.textContent,
      customerCell().title,
    ];
    expect(customerCellContents()).toEqual(["none", "Northwind Cafe", ""]);

    act(() => void runtime.writeCells(ordersPath, [{ rowKey: "1001", colId: "customer", value: "Contoso" }]));
    expect(customerCellContents()).toEqual(["saving", "Contoso", ""]);
    expect(customerCell().getAttribute("aria-invalid")).toBeNull();
    await act(async () => answer({ kind: "refused", reason: "The order is locked" }));
    expect(customerCellContents()).toEqual(["refused", "Contoso", "Not saved: The order is locked"]);
    expect(customerCell().getAttribute("aria-invalid")).toBe("true");
    await click("Retry");
    expect(customerCellContents()).toEqual(["saving", "Contoso", ""]);
    await act(async () => answer({ kind: "unclear", reason: new Error("The connection dropped") }));
    expect(customerCellContents()).toEqual([
      "unclear",
      "Contoso",
      "Couldn't confirm this was saved: The connection dropped",
    ]);
    await click("Cancel edit");
    expect(customerCellContents()).toEqual(["none", "Northwind Cafe", ""]);
    runtime.dispose();
  });
});

describe("the row a host's renderer is given", () => {
  it("is a new row, with the values it was added with, for a new row", () => {
    const { orders, lines } = schema.levels;
    const runtime = createGridRuntime({
      schema: { ...schema, levels: { orders: { ...orders, options: { canCreateDrafts: true } }, lines } },
      dataSource: createInMemoryDataSource(data),
    });
    act(() =>
      root.render(
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>,
      ),
    );
    act(() => void runtime.addDraft(ordersPath, { customer: "Contoso" }));
    const rows = [...container.querySelectorAll<HTMLElement>('[data-grid-part="row"]')];
    expect(rows.map((row) => row.dataset.rowKind)).toEqual(["record", "draft", "draft"]);
    expect(rows.map((row) => row.querySelector('[data-col-id="customer"]')!.textContent)).toEqual([
      "Northwind Cafe",
      "Contoso",
      "",
    ]);
    act(() => runtime.dispose());
  });

  it("is the same object while only its expansion changes, so that no cell of it is drawn again", () => {
    const rowsSeen: LevelRow[] = [];
    const watching: GridSchema = {
      ...schema,
      levels: {
        ...schema.levels,
        orders: {
          ...schema.levels.orders,
          columns: schema.levels.orders.columns.map((column) => ({
            ...column,
            renderCell: (props: CellRenderProps) => {
              rowsSeen.push(props.row);
              return column.renderCell(props);
            },
          })),
        },
      },
    };
    act(() =>
      root.render(
        <OwnedGrid schema={watching} dataSource={createInMemoryDataSource([data[0]])} areDetailsExpandedByDefault />,
      ),
    );
    rowsSeen.length = 0;

    pressOn(document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]'));
    expect(document.querySelector('[data-grid-part="details-level"]')).toBeNull();
    expect(rowsSeen).toEqual([]);
  });
});

describe("a level that is loading or failed", () => {
  const twice = [data[0], data[0]];
  const grid = () => document.querySelector('[data-testid="grid"]');
  const retry = () => document.querySelector<HTMLButtonElement>('[data-grid-part="level-status-retry"]')!;
  const reportError = vi.fn<(error: unknown) => void>();
  const render = (dataSource: DataSource, areDetailsExpandedByDefault = true) =>
    act(() =>
      root.render(
        <>
          <h1>Host app</h1>
          <OwnedGrid
            schema={schema}
            dataSource={dataSource}
            areDetailsExpandedByDefault={areDetailsExpandedByDefault}
          />
        </>,
      ),
    );

  beforeEach(() => {
    reportError.mockClear();
    vi.stubGlobal("reportError", reportError);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("says it is loading until the rows come, at each depth", async () => {
    const source = createInMemoryDataSource(data);
    const answers: (() => void)[] = [];
    render({
      fetch: (request, signal) => new Promise((resolve) => answers.push(() => resolve(source.fetch(request, signal)))),
    });
    const status = () => document.querySelector('[role="status"]')?.textContent;
    expect(status()).toBe("Loading Orders…");
    expect(grid()?.getAttribute("aria-busy")).toBe("true");
    expect(grid()?.textContent).toContain("Customer");

    await act(async () => answers.shift()!());
    expect(grid()?.textContent).toContain("Northwind Cafe");
    expect(grid()?.hasAttribute("aria-busy")).toBe(false);
    expect(status()).toBe("Loading Lines…");

    await act(async () => answers.shift()!());
    expect(grid()?.textContent).toContain("BEAN-GUJI");
    expect(status()).toBeUndefined();
  });

  it("shows the error of its first load, tells the host, and loads when asked again", () => {
    const source = createInMemoryDataSource(data);
    let isDown = true;
    render({
      fetch(request, signal) {
        if (isDown) throw new Error("503 from the orders service");
        return source.fetch(request, signal);
      },
    });
    expect(container.textContent).toContain("Host app");
    expect(alert()?.textContent).toContain("Failed to load Orders: 503 from the orders service");
    expect(reportError).toHaveBeenCalledExactlyOnceWith(new Error("503 from the orders service"));

    isDown = false;
    pressOn(retry());
    expect(alert()).toBeNull();
    expect(grid()?.textContent).toContain("Northwind Cafe");
  });

  it("keeps its rows when later ones cannot be shown, and drops the error when good ones come", () => {
    const source = createInMemoryDataSource(data);
    render(source);
    act(() => source.replaceRows(twice));
    expect(alert()?.textContent).toContain('orders[1] (rowKey "1001")');
    expect(grid()?.textContent).toContain("Northwind Cafe");
    expect(reportError).toHaveBeenCalledTimes(1);

    act(() => source.replaceRows([{ ...data[0], values: { customer: "Contoso" } }]));
    expect(alert()).toBeNull();
    expect(grid()?.textContent).toContain("Contoso");
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("shows bad rows under a row where they would be, once that row is expanded", () => {
    render(createInMemoryDataSource([{ ...data[0], childLevels: { lines: [null as unknown as RowNode] } }]), false);
    expect(reportError).not.toHaveBeenCalled();

    pressOn(chevron());
    expect(document.querySelector('[data-grid-part="details-level"] [role="alert"]')?.textContent).toContain(
      "lines[0]",
    );
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(grid()?.textContent).toContain("Northwind Cafe");
  });

  it("says so and offers a retry when a level under a row has no rows and cannot be refreshed", () => {
    const source = createInMemoryDataSource([{ ...data[0], childLevels: { lines: [] } }]);
    let isDown = false;
    let linesChanged = () => {};
    render({
      fetch(request, signal) {
        if (isDown) throw new Error("503 from the lines service");
        return source.fetch(request, signal);
      },
      subscribeRowsChanged(notify) {
        linesChanged = () => notify({ path: LevelPath.child(LevelPath.root("orders"), data[0].rowKey, "lines") });
        return () => {};
      },
    });
    expect(lineLevelCount()).toBe(0);

    isDown = true;
    act(() => linesChanged());
    expect(alert()?.textContent).toContain("Couldn't refresh Lines: 503 from the lines service");

    isDown = false;
    pressOn(retry());
    expect(alert()).toBeNull();
    expect(lineLevelCount()).toBe(0);
  });

  it("is reported to the console where there is no reportError", () => {
    vi.stubGlobal("reportError", undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    render(createInMemoryDataSource(twice));
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.any(String) }));
  });

  it("is told apart from a bug in the grid, which leaves the host app and shows the fault", () => {
    bug.isThrowingNext = true;
    render(createInMemoryDataSource(data));
    expect(container.textContent).toContain("Host app");
    expect(document.querySelector('[data-grid-part="fault"]')).not.toBeNull();
    expect(reportError).toHaveBeenCalledExactlyOnceWith(new Error("a bug"));
  });
});

describe("the heading over the rows under a row", () => {
  const { orders, lines } = schema.levels;
  const renderLabelLink = ({ path }: { readonly path: LevelPath }) => (
    <a href={`#/lines?order=${pathEdgesOf(path)[0].rowKey}`}>Open</a>
  );
  const heading = () => container.querySelector('[data-grid-part="level-label-row"]');
  const link = () => heading()!.querySelector("a")!;
  const render = (dataSource: DataSource) =>
    act(() =>
      root.render(
        <OwnedGrid
          schema={{
            ...schema,
            levels: {
              orders: { ...orders, renderLabelLink },
              lines: { ...lines, label: "Order lines", renderLabelLink },
            },
          }}
          dataSource={dataSource}
          areDetailsExpandedByDefault
        />,
      ),
    );

  it("has the level's label and the host's link, which knows the row they are under", () => {
    render(createInMemoryDataSource(data));
    expect(heading()?.textContent).toBe("Order linesOpen");
    expect(link().getAttribute("href")).toBe("#/lines?order=1001");
    // The root level has no heading, so its link is nowhere.
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });

  it("is there, with the link, when the rows under the row could not be loaded", () => {
    const source = createInMemoryDataSource(data);
    render({
      fetch(request, signal) {
        if (LevelPath.levelName(request.path) === "lines") throw new Error("503");
        return source.fetch(request, signal);
      },
    });
    expect(alert()?.textContent).toContain("Failed to load Order lines: 503");
    expect(link().getAttribute("href")).toBe("#/lines?order=1001");
  });

  it("leaves a press and a key on the link to the browser", () => {
    render(createInMemoryDataSource(data));
    const events = [
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }),
    ];
    for (const event of events) act(() => void link().dispatchEvent(event));
    expect(events.map(({ defaultPrevented }) => defaultPrevented)).toEqual([false, false, false]);
  });
});

describe("a runtime the host owns", () => {
  function FirstRowToolbar({ runtime }: { runtime: ReactGridRuntime }) {
    const firstRowId = rowReferencesBetween(useTopic(runtime, topics.rowSequence(ordersPath))!, 0, 1)[0]!.id;
    const view = useTopic(runtime, topics.row(firstRowId))!;
    return (
      <button
        data-testid="toolbar"
        onClick={() =>
          runtime.dispatch({
            do: "setDetailsExpanded",
            rowId: firstRowId,
            isExpanded: !view.isDetailsExpanded,
          })
        }
      >
        {view.isDetailsExpanded ? "Hide lines" : "Show lines"}
      </button>
    );
  }

  // The schema is made anew on every render, as in a host that writes it inline.
  function Host({ children }: { children?: (runtime: ReactGridRuntime) => ReactNode }) {
    const runtime = useOwnedGridRuntime(() =>
      createGridRuntime({
        schema: { ...schema },
        dataSource: createInMemoryDataSource(data),
        areDetailsExpandedByDefault: false,
      }),
    );
    if (!runtime) return null;
    return (
      <GridRuntimeProvider runtime={runtime}>
        <FirstRowToolbar runtime={runtime} />
        <NuagridRoot />
        {children?.(runtime)}
      </GridRuntimeProvider>
    );
  }

  const toolbar = () => document.querySelector<HTMLButtonElement>('[data-testid="toolbar"]')!;

  it("drives the grid from a toolbar, and the toolbar from the grid", () => {
    act(() => root.render(<Host />));
    act(() => toolbar().click());
    expect(lineLevelCount()).toBe(1);
    expect(chevron().getAttribute("aria-expanded")).toBe("true");

    pressOn(chevron());
    expect(lineLevelCount()).toBe(0);
    expect(toolbar().textContent).toBe("Show lines");
  });

  it("is never rendered after it is disposed when <Activity> hides and shows the grid", () => {
    const lives: string[] = [];
    function Probe({ runtime }: { runtime: ReactGridRuntime }) {
      lives.push(useTopic(runtime, topics.grid()).life);
      return null;
    }
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Host>{(runtime) => <Probe runtime={runtime} />}</Host>
        <OwnedGrid schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />
      </Activity>
    );
    act(() => root.render(page("visible")));
    expect(runtimes.live.size).toBe(2);
    act(() => root.render(page("hidden")));
    expect(runtimes.live.size).toBe(0);
    act(() => root.render(page("visible")));

    expect(runtimes.live.size).toBe(2);
    expect(new Set(lives)).toEqual(new Set(["live"]));
    expect(document.querySelectorAll('[data-testid="grid"]')).toHaveLength(2);
    expect(toolbar().textContent).toBe("Show lines");
    expect(container.textContent).toContain("BEAN-GUJI");
  });

  it("draws nothing once it is disposed", () => {
    const runtime = createGridRuntime({
      schema,
      dataSource: createInMemoryDataSource(data),
      areDetailsExpandedByDefault: true,
    });
    act(() =>
      root.render(
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>,
      ),
    );
    expect(container.textContent).toContain("Northwind Cafe");

    act(() => runtime.dispose());
    expect(container.innerHTML).toBe("");
  });

  it("lets a host watch a topic nothing else watches", () => {
    const source = createInMemoryDataSource(data);
    const runtime = createGridRuntime({ schema, dataSource: source, areDetailsExpandedByDefault: true });
    function Status() {
      return <output>{useTopic(runtime, topics.level(ordersPath))?.rowCount} orders</output>;
    }
    act(() => root.render(<Status />));
    expect(container.textContent).toBe("1 orders");

    act(() => source.replaceRows([]));
    expect(container.textContent).toBe("0 orders");
  });

  it("shows the view of whichever topic a component watches now", () => {
    const [first] = data;
    const second = { ...first, rowKey: "1002", values: { number: "SO-1002", customer: "Harbor Books", total: 12 } };
    const source = createInMemoryDataSource([first, second]);
    const runtime = createGridRuntime({ schema, dataSource: source, areDetailsExpandedByDefault: true });
    const [firstId, secondId] = rowReferencesBetween(runtime.read(topics.rowSequence(ordersPath))!, 0, 2).map(
      (row) => row!.id,
    );
    const [lines] = runtime.read(topics.row(firstId))!.detailPaths;
    function Watcher({ topic }: { topic: Topic }) {
      return <output>{JSON.stringify(useTopic(runtime, topic))}</output>;
    }
    const watch = (topic: Topic) => {
      act(() => root.render(<Watcher topic={topic} />));
      return container.textContent;
    };

    // Each differs from the one before in what it names, or in how much it takes to name it.
    expect(watch(topics.cell(firstId, "number"))).toContain("SO-1001");
    expect(watch(topics.cell(firstId, "customer"))).toContain("Northwind Cafe");
    expect(watch(topics.cell(secondId, "customer"))).toContain("Harbor Books");
    expect(watch(topics.rowValues(secondId))).toBe(JSON.stringify(second.values));
    expect(watch(topics.cursor())).toBe(JSON.stringify({ at: "none" }));
    expect(watch(topics.grid())).toContain("live");
    expect(watch(topics.level(ordersPath))).toContain('"rowCount":2');
    expect(watch(topics.rowSequence(ordersPath))).toBe(JSON.stringify(runtime.read(topics.rowSequence(ordersPath))));
    expect(watch(topics.rowSequence(lines))).toBe(JSON.stringify(runtime.read(topics.rowSequence(lines))));
    expect(watch(topics.rowValues(firstId))).toBe(JSON.stringify(first.values));

    const renamed = { ...first, values: { ...first.values, customer: "Contoso" } };
    act(() => source.replaceRows([renamed, second]));
    expect(container.textContent).toBe(JSON.stringify(renamed.values));
  });

  it("restarts only for a new key, whatever else the host renders", () => {
    act(() => root.render(<Host key="a" />));
    act(() => toolbar().click());

    act(() => root.render(<Host key="a" />));
    expect(lineLevelCount()).toBe(1);

    act(() => root.render(<Host key="b" />));
    expect(lineLevelCount()).toBe(0);
  });
});

describe("the cursor", () => {
  /** The cell in column `colId` of the row whose key is `rowKey`. */
  const cell = (rowKey: string, colId: string) =>
    document.querySelector(
      `[data-grid-part="row"][data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`,
    );
  const cursorCells = () => [...document.querySelectorAll('[data-grid-part="cell"][data-cursor="true"]')];

  function HostWithRuntime({ onRuntime }: { onRuntime: (runtime: ReactGridRuntime) => void }) {
    const runtime = useOwnedGridRuntime(() =>
      createGridRuntime({ schema, dataSource: createInMemoryDataSource(data) }),
    );
    if (!runtime) return null;
    onRuntime(runtime);
    return (
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>
    );
  }

  it("goes to a pressed cell, which alone is marked, and a chevron expands its row without moving it", () => {
    let runtime: ReactGridRuntime | undefined;
    act(() => root.render(<HostWithRuntime onRuntime={(made) => (runtime = made)} />));
    expect(cursorCells()).toEqual([]);

    pressOn(cell("1001", "customer"));
    expect(cursorCells()).toEqual([cell("1001", "customer")]);
    expect(runtime!.read(topics.cursor())).toEqual({
      at: "cell",
      rowId: RowId.createForEntity(ordersPath, "1001"),
      colId: "customer",
    });

    pressOn(chevron());
    expect(lineLevelCount()).toBe(1);
    expect(cursorCells()).toEqual([cell("1001", "customer")]);

    pressOn(cell("b", "qty"));
    expect(cursorCells()).toEqual([cell("b", "qty")]);
  });

  it("shows and hides its row's lines by Space on the column whose cells draw the chevron, and on no other", () => {
    let runtime: ReactGridRuntime | undefined;
    act(() => root.render(<HostWithRuntime onRuntime={(made) => (runtime = made)} />));
    const space = {
      do: "pressKey",
      key: " ",
      pressedOn: "cursor",
      hasShift: false,
      hasControl: false,
      hasAlt: false,
      hasMeta: false,
      pageRowCount: 10,
    } as const;
    const pressSpace = () => act(() => runtime!.dispatch(space));

    pressOn(cell("1001", "customer"));
    pressSpace();
    expect(lineLevelCount()).toBe(0);
    pressOn(cell("1001", "number"));
    pressSpace();
    expect(lineLevelCount()).toBe(1);
    pressSpace();
    expect(lineLevelCount()).toBe(0);
  });

  it("is not moved by any button but the primary one, nor by a press outside a cell", () => {
    let runtime: ReactGridRuntime | undefined;
    act(() => root.render(<HostWithRuntime onRuntime={(made) => (runtime = made)} />));
    act(() => cell("1001", "customer")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 })));
    pressOn(document.querySelector('[data-grid-part="header-cell"]'));
    expect(runtime!.read(topics.cursor())).toEqual({ at: "none" });
  });

  it("marks a whole row the host put it on, and none of its cells", () => {
    let runtime: ReactGridRuntime | undefined;
    act(() => root.render(<HostWithRuntime onRuntime={(made) => (runtime = made)} />));
    act(() => runtime!.dispatch({ do: "moveCursor", to: { rowId: RowId.createForEntity(ordersPath, "1001") } }));
    expect(document.querySelector('[data-grid-part="row"][data-cursor="true"]')?.getAttribute("data-row-key")).toBe(
      "1001",
    );
    expect(cursorCells()).toEqual([]);
  });

  it("is listened for once, on the grid's outermost box: no level, row or cell below it has a handler", () => {
    act(() =>
      root.render(
        <OwnedGrid schema={schema} dataSource={createInMemoryDataSource(data)} areDetailsExpandedByDefault />,
      ),
    );
    const outermost = document.querySelector('[data-testid="grid"]')!;
    expect(lineLevelCount()).toBe(1);
    const handlersOf = (element: Element) => {
      const propsKey = Object.keys(element).find((key) => key.startsWith("__reactProps$"));
      const props = propsKey ? ((element as unknown as Record<string, Record<string, unknown>>)[propsKey] ?? {}) : {};
      return Object.keys(props).filter((name) => /^on[A-Z]/.test(name) && props[name] !== undefined);
    };
    expect(handlersOf(outermost)).toEqual([
      "onMouseDown",
      "onPointerDown",
      "onDoubleClick",
      "onMouseOver",
      "onClick",
      "onContextMenu",
      "onKeyDownCapture",
      "onKeyDown",
      "onCopy",
      "onPaste",
      "onFocus",
      "onBlur",
    ]);
    const below = [...outermost.querySelectorAll("*")].filter((element) => handlersOf(element).length > 0);
    expect(below).toEqual([]);
  });
});

/** `source` for a grid with no editable cell, where the cursor goes with a row that the data loses. */
const readOnly = ({ commit: _commit, ...source }: DataSource): DataSource => source;

describe("keyboard focus", () => {
  /** The cell in column `colId` of the row whose key is `rowKey`. */
  const cell = (rowKey: string, colId: string) =>
    document.querySelector<HTMLElement>(
      `[data-grid-part="row"][data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`,
    )!;
  /** The grid's outermost box. */
  const box = () => document.querySelector<HTMLElement>('[data-testid="grid"]')!;
  const tabStops = () => [
    ...document.querySelectorAll('[data-grid-path][tabindex="0"], [data-grid-path] [tabindex="0"]'),
  ];
  const cursor = () => runtime!.read(topics.cursor());
  /** A key going down on what has focus, as the browser sends it. Says whether the grid kept it from the browser. */
  const pressKey = (key: string, modifiers: KeyboardEventInit = {}): "prevented" | "left to the browser" => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
    act(() => document.activeElement!.dispatchEvent(event));
    return event.defaultPrevented ? "prevented" : "left to the browser";
  };
  const orderId = (rowKey: string) => RowId.createForEntity(ordersPath, rowKey);
  const orders: RowNode[] = [
    data[0],
    { rowKey: "1002", levelName: "orders", values: { number: "SO-1002", customer: "Contoso", total: 80 } },
    { rowKey: "1003", levelName: "orders", values: { number: "SO-1003", customer: "Fabrikam", total: 12 } },
  ];
  let source: Omit<InMemoryDataSource, "fetch"> & Pick<DataSource, "fetch">;
  let runtime: ReactGridRuntime | undefined;
  let hostButton: HTMLButtonElement;

  function HostWithButton({
    gridSchema = schema,
    interceptKey,
  }: {
    gridSchema?: GridSchema;
    interceptKey?: KeyInterceptor;
  }) {
    const made = useOwnedGridRuntime(() => createGridRuntime({ schema: gridSchema, dataSource: readOnly(source) }));
    runtime = made ?? undefined;
    return (
      <>
        <button type="button">Collapse all</button>
        <input aria-label="Search" />
        {made ? (
          <GridRuntimeProvider runtime={made}>
            <NuagridRoot interceptKey={interceptKey} />
          </GridRuntimeProvider>
        ) : null}
      </>
    );
  }

  beforeEach(() => {
    source = createInMemoryDataSource(orders);
    act(() => root.render(<HostWithButton />));
    hostButton = container.querySelector("button")!;
  });

  it("is on the pressed cell, and the grid's one tab stop is its outermost box", () => {
    expect(tabStops()).toEqual([box()]);
    pressOn(cell("1002", "customer"));
    expect(document.activeElement).toBe(cell("1002", "customer"));
    expect(tabStops()).toEqual([box()]);
    expect(chevron().tabIndex).toBe(-1);
  });

  it("goes to the outermost box when the browser gives it to a cell the cursor is not on, as under a right click", () => {
    pressOn(cell("1002", "customer"));
    act(() => cell("1001", "number").focus());
    expect(document.activeElement).toBe(box());
    expect(cursor()).toEqual({ at: "cell", rowId: orderId("1002"), colId: "customer" });
  });

  it("is moved by one press for a press, also when the browser then focuses the pressed cell", () => {
    const dispatch = vi.spyOn(runtime!, "dispatch");
    pressOn(cell("1002", "customer"));
    act(() => cell("1002", "customer").focus());
    expect(dispatch.mock.calls).toEqual([
      [{ do: "press", rowId: orderId("1002"), colId: "customer", isDouble: false }],
    ]);
  });

  it("is taken by a host's move unless it keeps focus, which leaves focus where it was", () => {
    act(() => hostButton.focus());
    act(() => runtime!.dispatch({ do: "moveCursor", to: { rowId: orderId("1002"), colId: "total" }, focus: "keep" }));
    expect(document.activeElement).toBe(hostButton);
    act(() => runtime!.dispatch({ do: "moveCursor", to: { rowId: orderId("1003"), colId: "total" } }));
    expect(document.activeElement).toBe(cell("1003", "total"));
  });

  it("is taken by a press on the cursor's own cell, which changes no view", () => {
    act(() => runtime!.dispatch({ do: "moveCursor", to: { rowId: orderId("1002"), colId: "total" }, focus: "keep" }));
    act(() => hostButton.focus());
    pressOn(cell("1002", "total"));
    expect(document.activeElement).toBe(cell("1002", "total"));
  });

  it("follows the cursor when a refresh drops its row, only if the cursor's cell had it", () => {
    pressOn(cell("1002", "customer"));
    act(() => source.replaceRows([orders[0], orders[2]]));
    expect(document.activeElement).toBe(cell("1003", "customer"));

    act(() => hostButton.focus());
    act(() => source.replaceRows([orders[0]]));
    expect(runtime!.read(topics.cursor())).toEqual({ at: "cell", rowId: orderId("1001"), colId: "customer" });
    expect(document.activeElement).toBe(hostButton);
  });

  it("is not taken from the host's page by a move that keeps it, after the cursor went to none while its cell had it", () => {
    const search = container.querySelector("input")!;
    pressOn(cell("1002", "customer"));
    act(() => source.replaceRows([]));
    expect(runtime!.read(topics.cursor())).toEqual({ at: "none" });
    act(() => search.focus());
    act(() => source.replaceRows(orders));
    act(() =>
      runtime!.dispatch({ do: "moveCursor", to: { rowId: orderId("1003"), colId: "customer" }, focus: "keep" }),
    );
    expect(document.activeElement).toBe(search);

    pressOn(cell("1001", "total"));
    act(() => runtime!.dispatch({ do: "moveCursor", to: null }));
    act(() => search.focus());
    act(() => runtime!.dispatch({ do: "moveCursor", to: { rowId: orderId("1002"), colId: "total" }, focus: "keep" }));
    expect(document.activeElement).toBe(search);
  });

  it("goes to the outermost box when the cursor goes to none while its cell had it, and the next key places the cursor", () => {
    const goesToNone: readonly (() => unknown)[] = [
      () => source.replaceRows([]),
      () => runtime!.dispatch({ do: "moveCursor", to: null }),
      () => runtime!.dispatch({ do: "moveCursor", to: null, focus: "keep" }),
    ];
    for (const goToNone of goesToNone) {
      pressOn(cell("1002", "customer"));
      act(() => void goToNone());
      expect(cursor()).toEqual({ at: "none" });
      expect(document.activeElement).toBe(box());
      act(() => source.replaceRows(orders));
      expect(document.activeElement).toBe(box());
      expect(pressKey("ArrowDown")).toBe("prevented");
      expect(document.activeElement).toBe(cell("1001", "number"));
    }
  });

  it("stays in the host's own field when the cursor goes to none", () => {
    const search = container.querySelector("input")!;
    for (const goToNone of [() => source.replaceRows([]), () => runtime!.dispatch({ do: "moveCursor", to: null })]) {
      act(() => source.replaceRows(orders));
      pressOn(cell("1002", "customer"));
      act(() => search.focus());
      act(() => void goToNone());
      expect(cursor()).toEqual({ at: "none" });
      expect(document.activeElement).toBe(search);
    }
  });

  it("stays in a field the host draws, and focuses, in place of the rows that leave", () => {
    function HostOfferingSearch() {
      const made = useOwnedGridRuntime(() => createGridRuntime({ schema, dataSource: readOnly(source) }));
      runtime = made ?? undefined;
      return made ? (
        <GridRuntimeProvider runtime={made}>
          <SearchWhenEmpty made={made} />
          <NuagridRoot />
        </GridRuntimeProvider>
      ) : null;
    }
    function SearchWhenEmpty({ made }: { made: ReactGridRuntime }) {
      return useTopic(made, topics.level(ordersPath))?.rowCount === 0 ? (
        <input aria-label="Other search" autoFocus />
      ) : null;
    }
    act(() => root.render(<HostOfferingSearch />));
    pressOn(cell("1002", "customer"));
    act(() => source.replaceRows([]));
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Other search"]'));
  });

  it("goes to the cell a batch puts the cursor on after it was none, and not to the outermost box", () => {
    pressOn(cell("1002", "customer"));
    act(() =>
      runtime!.batch(() => {
        runtime!.dispatch({ do: "moveCursor", to: null });
        runtime!.dispatch({ do: "moveCursor", to: { rowId: orderId("1003"), colId: "total" }, focus: "keep" });
      }),
    );
    expect(document.activeElement).toBe(cell("1003", "total"));
  });

  it("follows the cursor onto the row whose chevron collapses it, and stays on the cell while the chevron is pressed", () => {
    pressOn(chevron());
    pressOn(cell("b", "qty"));
    expect(document.activeElement).toBe(cell("b", "qty"));
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    act(() => chevron().dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
    expect(lineLevelCount()).toBe(0);
    expect(document.activeElement).toBe(cell("1001", "number"));
  });

  it("is given to a cell of a level opened in the same batch, and that cell is scrolled into view", () => {
    const scrolled: Element[] = [];
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
      scrolled.push(this);
    });
    const lineB = RowId.createForEntity(LevelPath.child(ordersPath, "1001", "lines"), "b");
    act(() =>
      runtime!.batch(() => {
        runtime!.dispatch({ do: "setDetailsExpanded", rowId: orderId("1001"), isExpanded: true });
        runtime!.dispatch({ do: "moveCursor", to: { rowId: lineB, colId: "qty" } });
      }),
    );
    expect(document.activeElement).toBe(cell("b", "qty"));
    expect(scrolled).toEqual([cell("b", "qty")]);
    vi.restoreAllMocks();
  });

  it("is given to the cell a host puts the cursor on from its own layout effect as the grid mounts", () => {
    function HostRestoringCursor({ isGridMounted }: { isGridMounted: boolean }) {
      const made = useOwnedGridRuntime(() => createGridRuntime({ schema, dataSource: readOnly(source) }));
      runtime = made ?? undefined;
      useLayoutEffect(() => {
        if (isGridMounted) made?.dispatch({ do: "moveCursor", to: { rowId: orderId("1003"), colId: "customer" } });
      }, [made, isGridMounted]);
      return made && isGridMounted ? (
        <GridRuntimeProvider runtime={made}>
          <NuagridRoot />
        </GridRuntimeProvider>
      ) : null;
    }
    act(() => root.render(<HostRestoringCursor isGridMounted={false} />));
    act(() => root.render(<HostRestoringCursor isGridMounted />));
    expect(runtime!.read(topics.cursor())).toEqual({ at: "cell", rowId: orderId("1003"), colId: "customer" });
    expect(document.activeElement).toBe(cell("1003", "customer"));
  });

  it("redraws the two cells a move from cell to cell leaves and comes to, and no other", () => {
    const cellRenderCalls: string[] = [];
    const counted: GridSchema = {
      ...schema,
      levels: Object.fromEntries(
        Object.entries(schema.levels).map(([name, level]) => [
          name,
          {
            ...level,
            columns: level.columns.map((column) => ({
              ...column,
              renderCell: (props: CellRenderProps) => {
                cellRenderCalls.push(`${RowId.rowKey(props.row.id)}.${column.id}`);
                return column.renderCell(props);
              },
            })),
          },
        ]),
      ),
    };
    act(() => root.render(<HostWithButton key="counted" gridSchema={counted} />));
    pressOn(cell("1001", "customer"));
    cellRenderCalls.length = 0;
    pressOn(cell("1003", "total"));
    expect(cellRenderCalls.sort()).toEqual(["1001.customer", "1003.total"]);
    cellRenderCalls.length = 0;
    pressKey("ArrowUp");
    expect(cellRenderCalls.sort()).toEqual(["1002.total", "1003.total"]);
  });

  it("goes with the cursor from cell to cell by key, and the browser does not act on a key the grid used", () => {
    pressOn(cell("1002", "customer"));
    expect(pressKey("ArrowDown")).toBe("prevented");
    expect(document.activeElement).toBe(cell("1003", "customer"));
    expect(document.querySelectorAll('[data-cursor="true"]')).toHaveLength(1);
    // From the last row to the first, and the page does not scroll.
    expect(pressKey("ArrowDown")).toBe("prevented");
    expect(document.activeElement).toBe(cell("1001", "customer"));
    pressKey("End");
    expect(pressKey("Tab")).toBe("prevented");
    expect(document.activeElement).toBe(cell("1002", "number"));
    expect(pressKey("Tab", { shiftKey: true })).toBe("prevented");
    expect(document.activeElement).toBe(cell("1001", "total"));

    expect(pressKey("a")).toBe("left to the browser");
    expect(document.activeElement).toBe(cell("1001", "total"));
  });

  it("stays on the cell whose row Space shows and Enter hides the lines of, also after a press on its chevron", () => {
    pressOn(cell("1001", "number"));
    expect(pressKey(" ")).toBe("prevented");
    expect(lineLevelCount()).toBe(1);
    expect(pressKey("Enter")).toBe("prevented");
    expect(lineLevelCount()).toBe(0);
    pressOn(chevron());
    expect(lineLevelCount()).toBe(1);
    expect(document.activeElement).toBe(cell("1001", "number"));
    pressKey("Enter");
    expect(lineLevelCount()).toBe(0);
  });

  it("goes to the outermost box by Escape, from where only a key that moves the cursor goes back to it", () => {
    pressOn(cell("1001", "number"));
    expect(pressKey("Escape")).toBe("prevented");
    expect(document.activeElement).toBe(box());
    // The next Escape is for what is around the grid, such as a dialog to close.
    expect(pressKey("Escape")).toBe("left to the browser");
    expect(document.activeElement).toBe(box());

    expect(pressKey("Tab")).toBe("left to the browser");
    // Shift goes down before Tab does.
    expect(pressKey("Shift", { shiftKey: true })).toBe("left to the browser");
    expect(pressKey("Tab", { shiftKey: true })).toBe("left to the browser");
    // The cursor is on the cell with the chevron, where Space and Enter would show the order's lines.
    const heard: string[] = [];
    const listener = (event: KeyboardEvent) => void heard.push(event.key);
    document.addEventListener("keydown", listener);
    for (const key of ["a", "F5", " ", "Enter"]) expect(pressKey(key)).toBe("left to the browser");
    expect(pressKey("r", { metaKey: true })).toBe("left to the browser");
    document.removeEventListener("keydown", listener);
    expect(heard).toEqual(["a", "F5", " ", "Enter", "r"]);
    expect(lineLevelCount()).toBe(0);
    expect(document.activeElement).toBe(box());

    expect(pressKey("ArrowDown")).toBe("prevented");
    expect(document.activeElement).toBe(cell("1002", "number"));
    pressKey("Escape");
    // The cursor is on its row's first cell already.
    expect(pressKey("Home")).toBe("prevented");
    expect(document.activeElement).toBe(cell("1002", "number"));
  });

  it("goes from the outermost box to the first cell by a key that moves the cursor, when there is none", () => {
    act(() => box().focus());
    expect(cursor()).toEqual({ at: "none" });
    expect(pressKey(" ")).toBe("left to the browser");
    expect(document.activeElement).toBe(box());
    expect(pressKey("ArrowDown")).toBe("prevented");
    expect(document.activeElement).toBe(cell("1001", "number"));
  });

  it("stays on the outermost box while a chevron or a refresh moves the cursor", () => {
    pressOn(chevron());
    pressOn(cell("b", "qty"));
    pressKey("Escape");
    pressOn(chevron());
    expect(cursor()).toEqual({ at: "cell", rowId: orderId("1001"), colId: "number" });
    expect(document.activeElement).toBe(box());
    act(() => source.replaceRows([orders[1], orders[2]]));
    expect(cursor()).toEqual({ at: "cell", rowId: orderId("1002"), colId: "number" });
    expect(document.activeElement).toBe(box());
  });

  it("comes from the host's page to the outermost box by a press on a chevron, so that the next key is the grid's", () => {
    act(() => hostButton.focus());
    pressOn(chevron());
    expect(document.activeElement).toBe(box());
    pressKey("ArrowDown");
    expect(document.activeElement).toBe(cell("1001", "number"));
  });

  it("on a control a host draws in a cell leaves every key to that control", () => {
    const [first, ...others] = schema.levels.orders.columns;
    const withLink: ColumnSchema = { ...first, renderCell: () => <button type="button">Open</button> };
    const gridSchema: GridSchema = {
      ...schema,
      levels: { ...schema.levels, orders: { ...schema.levels.orders, columns: [withLink, ...others] } },
    };
    act(() => root.render(<HostWithButton key="link" gridSchema={gridSchema} />));
    pressOn(cell("1001", "number"));
    const control = cell("1001", "number").querySelector("button")!;
    act(() => control.focus());
    const dispatch = vi.spyOn(runtime!, "dispatch");
    for (const key of ["ArrowDown", "Enter", " ", "Tab", "Escape"]) expect(pressKey(key)).toBe("left to the browser");
    expect(dispatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(control);
  });

  it("on a Retry button fetches the level once by Enter or Space, and no other key does anything there", async () => {
    vi.stubGlobal("reportError", () => {});
    source = { ...source, fetch: () => Promise.reject(new Error("503 from the orders service")) };
    act(() => root.render(<HostWithButton key="failing" />));
    await act(async () => {});
    const focusRetry = () =>
      act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="level-status-retry"]')!.focus());
    // A key on the outermost box sends no fetch, so each key here is tried on the button anew.
    const dispatch = vi.spyOn(runtime!, "dispatch");
    focusRetry();
    expect(pressKey("ArrowDown")).toBe("left to the browser");
    expect(dispatch).not.toHaveBeenCalled();
    for (const key of ["Enter", " "]) {
      focusRetry();
      expect(pressKey(key)).toBe("prevented");
      expect(dispatch.mock.calls).toEqual([[{ do: "refetchWhenShown", path: ordersPath }]]);
      dispatch.mockClear();
      expect(document.activeElement).toBe(box());
      // It fails again, and the button is back. Focus stays on the box.
      await act(async () => {});
      expect(document.activeElement).toBe(box());
    }
    vi.unstubAllGlobals();
  });

  it("goes from a Retry button to the outermost box by Enter or Space also when the fetch fails at once and the button stays", async () => {
    vi.stubGlobal("reportError", () => {});
    const fetch = vi.fn<DataSource["fetch"]>(() => {
      throw new Error("no connection");
    });
    source = { ...source, fetch };
    act(() => root.render(<HostWithButton key="failing at once" />));
    await act(async () => {});
    const retry = document.querySelector<HTMLButtonElement>('[data-grid-part="level-status-retry"]')!;
    for (const key of ["Enter", " "]) {
      act(() => retry.focus());
      fetch.mockClear();
      expect(pressKey(key)).toBe("prevented");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(retry.isConnected).toBe(true);
      expect(document.activeElement).toBe(box());
    }
    vi.unstubAllGlobals();
  });

  describe("on a button of the grid's own that is removed", () => {
    const linesPath = LevelPath.child(ordersPath, "1001", "lines");
    const retry = () => document.querySelector<HTMLButtonElement>('[data-grid-part="level-status-retry"]');
    const collapseAll = () => runtime!.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded: false });
    const refetchLines = () => runtime!.dispatch({ do: "refetchWhenShown", path: linesPath });
    const [numberColumn, customerColumn, ...otherColumns] = schema.levels.orders.columns;
    const withHostButton: ColumnSchema = { ...customerColumn, renderCell: () => <button type="button">Open</button> };
    const gridSchema: GridSchema = {
      ...schema,
      levels: {
        ...schema.levels,
        orders: { ...schema.levels.orders, columns: [numberColumn, withHostButton, ...otherColumns] },
      },
    };

    // Order 1001 is expanded and its lines have failed to load, so its level shows a Retry button.
    beforeEach(async () => {
      vi.stubGlobal("reportError", () => {});
      const inMemory = createInMemoryDataSource(orders);
      source = {
        ...inMemory,
        fetch: (request, signal) =>
          request.path === linesPath
            ? Promise.reject(new Error("503 from the lines service"))
            : inMemory.fetch(request, signal),
      };
      act(() => root.render(<HostWithButton key="lines fail" gridSchema={gridSchema} />));
      pressOn(chevron());
      await act(async () => {});
      act(() => retry()!.focus());
      expect(document.activeElement).toBe(retry());
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** Focus is on the outermost box, and the next key is the grid's. */
    const expectGridHasKeyboard = () => {
      expect(document.activeElement).toBe(box());
      expect(pressKey("ArrowDown")).toBe("prevented");
      expect(document.activeElement).toBe(cell("1001", "number"));
    };

    it("goes to the outermost box when a press on the parent row's chevron collapses the failed level", () => {
      pressOn(chevron());
      expect(retry()).toBeNull();
      expectGridHasKeyboard();
    });

    it("goes to the outermost box when the host collapses every row", () => {
      act(() => void collapseAll());
      expect(retry()).toBeNull();
      expectGridHasKeyboard();
    });

    it("goes to the outermost box when a changed line has the level fetched again, and stays there when that fails", async () => {
      act(() => source.updateRows(linesPath, [{ kind: "remove", rowKey: "a" }]));
      expect(retry()).toBeNull();
      expect(document.activeElement).toBe(box());
      await act(async () => {});
      expect(retry()).not.toBeNull();
      expectGridHasKeyboard();
    });

    it("goes to the outermost box when the host refetches the level, and stays there when that fails", async () => {
      for (const command of ["refetchWhenShown", "refetchImmediate"] as const) {
        act(() => retry()!.focus());
        act(() => void runtime!.dispatch({ do: command, path: linesPath }));
        expect(retry()).toBeNull();
        expect(document.activeElement).toBe(box());
        await act(async () => {});
        expect(retry()).not.toBeNull();
        expect(document.activeElement).toBe(box());
      }
      expectGridHasKeyboard();
    });

    it("goes to the outermost box when the button is a chevron, as after a right click, and its row leaves", () => {
      act(() => chevron().focus());
      act(() => source.replaceRows(orders.slice(1)));
      expect(document.activeElement).toBe(box());
    });

    it("is left alone on a control of the host's, in a cell or beside the grid, where the user went from the button", async () => {
      const inCell = cell("1002", "customer").querySelector("button")!;
      const search = container.querySelector("input")!;
      for (const control of [inCell, search]) {
        for (const removeRetry of [refetchLines, collapseAll]) {
          act(() => void runtime!.dispatch({ do: "setDetailsExpanded", rowId: orderId("1001"), isExpanded: true }));
          await act(async () => {});
          act(() => retry()!.focus());
          act(() => control.focus());
          // React gives focus back after a commit that took it, so `activeElement` alone would not show that the control lost it.
          const onBlur = vi.fn();
          control.addEventListener("blur", onBlur);
          act(() => void removeRetry());
          expect(retry()).toBeNull();
          expect(document.activeElement).toBe(control);
          await act(async () => {});
          expect(document.activeElement).toBe(control);
          expect(onBlur).not.toHaveBeenCalled();
          control.removeEventListener("blur", onBlur);
        }
      }
    });
  });

  describe("with a host's interceptKey", () => {
    const taking = (...keys: readonly string[]) =>
      vi.fn<KeyInterceptor>(({ key }) => (keys.includes(key) ? "consumed" : undefined));
    const renderAsking = (interceptKey: KeyInterceptor) =>
      act(() => root.render(<HostWithButton interceptKey={interceptKey} />));

    it("does nothing with a key the host takes on the cursor's cell, and keeps it from the browser", () => {
      const interceptKey = taking("ArrowDown");
      renderAsking(interceptKey);
      pressOn(cell("1002", "customer"));
      const dispatch = vi.spyOn(runtime!, "dispatch");
      expect(pressKey("ArrowDown", { ctrlKey: true })).toBe("prevented");
      expect(dispatch).not.toHaveBeenCalled();
      expect(interceptKey.mock.calls).toEqual([
        [
          {
            key: "ArrowDown",
            hasShift: false,
            hasControl: true,
            hasAlt: false,
            hasMeta: false,
            pressedOn: "cursor",
            location: cursor(),
          },
        ],
      ]);
      expect(document.activeElement).toBe(cell("1002", "customer"));
    });

    it("uses a key the host does not take as it would without interceptKey", () => {
      renderAsking(taking());
      pressOn(cell("1002", "customer"));
      expect(pressKey("ArrowDown")).toBe("prevented");
      expect(document.activeElement).toBe(cell("1003", "customer"));
      expect(pressKey("F2")).toBe("left to the browser");
      expect(pressKey("Escape")).toBe("prevented");
      expect(document.activeElement).toBe(box());
      expect(pressKey("Tab")).toBe("left to the browser");
    });

    it("lets the host take a key on the outermost box, Tab and Shift+Tab included", () => {
      const interceptKey = taking("Tab", "ArrowDown");
      renderAsking(interceptKey);
      act(() => box().focus());
      expect(pressKey("Tab")).toBe("prevented");
      expect(pressKey("Tab", { shiftKey: true })).toBe("prevented");
      expect(pressKey("ArrowDown")).toBe("prevented");
      expect(cursor()).toEqual({ at: "none" });
      expect(document.activeElement).toBe(box());
      expect(interceptKey.mock.calls.map(([{ pressedOn, hasShift }]) => [pressedOn, hasShift])).toEqual([
        ["grid", false],
        ["grid", true],
        ["grid", false],
      ]);
    });

    it("leaves focus on the cell when the host takes Escape", () => {
      renderAsking(taking("Escape"));
      pressOn(cell("1002", "customer"));
      expect(pressKey("Escape")).toBe("prevented");
      expect(document.activeElement).toBe(cell("1002", "customer"));
    });

    it("lets the host take Enter on a Retry button, so that no fetch is sent", async () => {
      vi.stubGlobal("reportError", () => {});
      source = { ...source, fetch: () => Promise.reject(new Error("503 from the orders service")) };
      const interceptKey = taking("Enter");
      act(() => root.render(<HostWithButton key="failing" interceptKey={interceptKey} />));
      await act(async () => {});
      act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="level-status-retry"]')!.focus());
      const dispatch = vi.spyOn(runtime!, "dispatch");
      expect(pressKey("Enter")).toBe("prevented");
      expect(dispatch).not.toHaveBeenCalled();
      expect(interceptKey.mock.lastCall![0].pressedOn).toBe("levelStatusRetry");
      vi.unstubAllGlobals();
    });

    it("tells the error listeners when the host's interceptKey throws, and uses the key", () => {
      const bug = new Error("a bug in interceptKey");
      renderAsking(() => {
        throw bug;
      });
      const onError = vi.fn();
      runtime!.on("error", onError);
      pressOn(cell("1002", "customer"));
      expect(pressKey("ArrowDown")).toBe("prevented");
      expect(onError).toHaveBeenCalledExactlyOnceWith(bug);
      expect(document.activeElement).toBe(cell("1003", "customer"));
    });

    it("does not ask about a key in a control the host draws in a cell, one that composes text, or a script's key command", () => {
      const [first, ...others] = schema.levels.orders.columns;
      const withLink: ColumnSchema = { ...first, renderCell: () => <button type="button">Open</button> };
      const interceptKey = taking("ArrowDown", "Enter");
      act(() =>
        root.render(
          <HostWithButton
            key="link"
            interceptKey={interceptKey}
            gridSchema={{
              ...schema,
              levels: { ...schema.levels, orders: { ...schema.levels.orders, columns: [withLink, ...others] } },
            }}
          />,
        ),
      );
      pressOn(cell("1001", "number"));
      expect(pressKey("Enter", { isComposing: true })).toBe("left to the browser");
      act(() => cell("1001", "number").querySelector("button")!.focus());
      expect(pressKey("Enter")).toBe("left to the browser");
      act(() => {
        const key = { key: "ArrowDown", hasShift: false, hasControl: false, hasAlt: false, hasMeta: false };
        runtime!.dispatch({ do: "pressKey", ...key, pressedOn: "cursor", pageRowCount: 10 });
      });
      expect(cursor()).toEqual({ at: "cell", rowId: orderId("1002"), colId: "number" });
      expect(interceptKey).not.toHaveBeenCalled();
    });
  });
});
