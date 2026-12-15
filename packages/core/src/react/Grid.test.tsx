// @vitest-environment happy-dom
import { Activity, StrictMode, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Grid,
  GridRoot,
  GridRuntimeProvider,
  createGridRuntime,
  currency,
  identifier,
  number,
  text,
  topics,
  useGridRuntimeEffect,
  useTopic,
  withRowExpansionColumn,
  type ColumnSchema,
  type GridRuntime,
  type GridSchema,
  type TreeNode,
} from "./index";
import { rowKey } from "../core/shared";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Makes the real transition throw once, as a bug in it would.
const bug = vi.hoisted(() => ({ next: false }));
vi.mock("../core/transition", async (importOriginal) => {
  const core = await importOriginal<typeof import("../core/transition")>();
  const transition: typeof core.transition = (state, input) => {
    if (!bug.next) return core.transition(state, input);
    bug.next = false;
    throw new Error("a bug");
  };
  return { ...core, transition };
});

// Watches the real runtimes: which are live, and whether a grid was still on
// the page when its runtime was disposed.
const runtimes = vi.hoisted(() => ({
  live: new Set<{ dispose: () => void }>(),
  disposedWhileDrawn: 0,
}));
vi.mock("../shell", async (importOriginal) => {
  const shell = await importOriginal<typeof import("../shell")>();
  const createGridRuntime: typeof shell.createGridRuntime = (options) => {
    const made = shell.createGridRuntime(options);
    const runtime: typeof made = {
      ...made,
      dispose() {
        runtimes.live.delete(runtime);
        if (document.querySelector('[data-testid="grid"]')) runtimes.disposedWhileDrawn++;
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
  runtimes.disposedWhileDrawn = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [
        withRowExpansionColumn(identifier({ id: "number", name: "Order", width: { min: 132, max: 148 } })),
        text({ id: "customer", name: "Customer", width: { min: 200 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { min: 120, max: 136 } }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "sku", name: "SKU", width: { min: 124, max: 136 } }),
        text({ id: "item", name: "Line item", width: { min: 236, max: 308 } }),
        number({ id: "qty", name: "Qty", width: { min: 76, max: 88 } }),
      ],
    },
  },
};

const data: TreeNode[] = [
  {
    rowKey: "1001",
    levelName: "orders",
    columns: { number: "SO-1001", customer: "Northwind Cafe", total: 529 },
    children: {
      lines: [
        { rowKey: "a", levelName: "lines", columns: { sku: "BEAN-GUJI", item: "Ethiopia Guji, 1 kg", qty: 6 } },
        { rowKey: "b", levelName: "lines", columns: { sku: "BEAN-HUI", item: "Colombia Huila, 1 kg", qty: 4 } },
      ],
    },
  },
];

describe("Plain React Grid renderer", () => {
  it("renders root and nested levels using column presets", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));

    const rootGrid = document.querySelector('[data-testid="grid"]');
    expect(rootGrid).not.toBeNull();
    expect(rootGrid?.textContent).toContain("SO-1001");
    expect(rootGrid?.textContent).toContain("Northwind Cafe");
    expect(rootGrid?.textContent).toContain("BEAN-GUJI");
    expect(rootGrid?.textContent).toContain("Colombia Huila, 1 kg");
  });

  it("toggles nested child rows via the expansion chevron", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));

    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
    const chevron = document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]');
    expect(chevron).not.toBeNull();

    act(() => chevron?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);

    act(() => chevron?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
  });

  it("draws the header of a grid without rows, and nothing for a child level without rows", () => {
    act(() => root.render(<Grid schema={schema} data={[]} />));
    expect(document.querySelector('[data-testid="grid"]')?.textContent).toContain("Customer");

    act(() => root.render(<Grid schema={schema} data={[{ ...data[0], children: { lines: [] } }]} />));
    expect(container.textContent).toContain("Northwind Cafe");
    expect(document.querySelector('[data-grid-part="child-level"]')).toBeNull();
  });

  it("still toggles rows under StrictMode", () => {
    act(() =>
      root.render(
        <StrictMode>
          <Grid schema={schema} data={data} />
        </StrictMode>,
      ),
    );
    act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);
  });

  it("draws new data and keeps collapsed rows collapsed", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));
    act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')?.click());

    const renamed = { ...data[0], columns: { ...data[0].columns, customer: "Contoso" } };
    const added: TreeNode = { rowKey: "1002", levelName: "orders", columns: { number: "SO-1002" } };
    act(() => root.render(<Grid schema={schema} data={[renamed, added]} />));

    const rows = [...document.querySelectorAll('[data-grid-part="row"]')].map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Contoso");
    expect(rows[1]).toContain("SO-1002");
  });

  it("never draws a new schema's columns over the old data", () => {
    const people: GridSchema = {
      rootLevel: "people",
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
    act(() => root.render(<Grid key="orders" schema={schema} data={data} />));
    act(() =>
      root.render(
        <Grid
          key="people"
          schema={people}
          data={[{ rowKey: "p1", levelName: "people", columns: { tags: ["admin", "staff"] } }]}
        />,
      ),
    );

    const grid = document.querySelector('[data-testid="grid"]');
    expect(grid?.getAttribute("data-grid-level")).toBe("people");
    expect(grid?.textContent).toContain("admin, staff");
    expect(grid?.textContent).not.toContain("SO-1001");
  });

  it("keeps its runtime and expanded rows when the schema changes, and says once that a key is needed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const grid = (gridSchema: GridSchema) => <Grid schema={gridSchema} data={data} defaultExpanded="none" />;
    act(() => root.render(grid(schema)));
    act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')?.click());
    const [runtime] = runtimes.live;
    expect(warn).not.toHaveBeenCalled();

    act(() => root.render(grid({ ...schema })));
    act(() => root.render(grid({ ...schema })));
    expect([...runtimes.live]).toEqual([runtime]);
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("`key`"));
    warn.mockRestore();
  });

  it("starts a fresh grid for a new key, and disposes the old runtime", () => {
    const grid = (key: string) => <Grid key={key} schema={schema} data={data} />;
    act(() => root.render(grid("a")));
    act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);
    const [old] = runtimes.live as Set<GridRuntime>;

    act(() => root.render(grid("b")));
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
    expect(runtimes.live.size).toBe(1);
    expect(runtimes.live.has(old)).toBe(false);
  });

  it("keeps one live runtime while mounted and none after, and never draws a disposed one", () => {
    const strictGrid = (key: string) => (
      <StrictMode>
        <Grid key={key} schema={schema} data={data} />
      </StrictMode>
    );
    act(() => root.render(strictGrid("a")));
    expect(runtimes.live.size).toBe(1);

    act(() => root.render(strictGrid("b")));
    expect(runtimes.live.size).toBe(1);

    act(() => root.render(null));
    expect(runtimes.live.size).toBe(0);
    expect(runtimes.disposedWhileDrawn).toBe(0);
  });

  it("replaces a faulted grid with an error, and survives new data after it", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));
    const [runtime] = runtimes.live as Set<GridRuntime>;
    bug.next = true;
    act(() => {
      expect(() => runtime.dispatch({ do: "setData", data: [] })).toThrow("a bug");
    });
    expect(document.querySelector('[data-testid="grid"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();

    act(() => root.render(<Grid schema={schema} data={[...data]} />));
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe("rows that did not change", () => {
  const drawn: string[] = [];
  const counted = (column: ColumnSchema): ColumnSchema => ({
    ...column,
    renderCell: (props) => {
      drawn.push(`${rowKey(props.row.id)}.${column.id}`);
      return column.renderCell(props);
    },
  });
  const countedSchema: GridSchema = {
    ...schema,
    levels: Object.fromEntries(
      Object.entries(schema.levels).map(([name, level]) => [name, { ...level, columns: level.columns.map(counted) }]),
    ),
  };
  const orders: TreeNode[] = Array.from({ length: 100 }, (_, index) => ({
    ...data[0],
    rowKey: `o${index}`,
    columns: { number: `SO-${index}`, customer: "Northwind Cafe", total: index },
  }));
  const page = (rows: readonly TreeNode[]) => <Grid schema={countedSchema} data={rows} />;

  beforeEach(() => {
    act(() => root.render(page(orders)));
    expect(drawn).toHaveLength(100 * 3 + 200 * 3);
    drawn.length = 0;
  });
  afterEach(() => {
    drawn.length = 0;
  });

  it("are not drawn again for a new array of the same nodes", () => {
    act(() => root.render(page([...orders])));
    expect(drawn).toEqual([]);
  });

  it("are not drawn again when one row among them changes", () => {
    const changed = { ...orders[42], columns: { ...orders[42].columns, customer: "Contoso" } };
    act(() => root.render(page(orders.map((order) => (order === orders[42] ? changed : order)))));
    expect(drawn).toEqual(["o42.number", "o42.customer", "o42.total"]);
    expect(container.textContent).toContain("Contoso");
  });
});

describe("data the grid cannot show", () => {
  const twice = [data[0], data[0]];
  const alert = () => document.querySelector('[role="alert"]');
  const grid = () => document.querySelector('[data-testid="grid"]');
  const reportError = vi.fn<(error: unknown) => void>();
  const app = (rows: readonly TreeNode[]) => (
    <>
      <h1>Host app</h1>
      <Grid schema={schema} data={rows} />
    </>
  );

  beforeEach(() => {
    reportError.mockClear();
    vi.stubGlobal("reportError", reportError);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("on the first render is reported and shows an error, until good data comes", () => {
    act(() => root.render(app(twice)));
    expect(container.textContent).toContain("Host app");
    expect(alert()).not.toBeNull();
    expect(grid()).toBeNull();
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining('orders[1] (rowKey "1001")') }),
    );

    act(() => root.render(app(data)));
    expect(alert()).toBeNull();
    expect(grid()?.textContent).toContain("Northwind Cafe");
  });

  it("on a later render is reported and leaves the old rows, until good data comes", () => {
    act(() => root.render(app(data)));
    act(() => root.render(app([null as unknown as TreeNode])));
    expect(container.textContent).toContain("Host app");
    expect(alert()).toBeNull();
    expect(grid()?.textContent).toContain("Northwind Cafe");
    expect(reportError).toHaveBeenCalledTimes(1);

    act(() => root.render(app([{ ...data[0], columns: { customer: "Contoso" } }])));
    expect(grid()?.textContent).toContain("Contoso");
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("under a collapsed row is reported when the row is expanded, and the row stays collapsed", () => {
    const order = { ...data[0], children: { lines: [null as unknown as TreeNode] } };
    act(() => root.render(<Grid schema={schema} data={[order]} defaultExpanded="none" />));
    expect(reportError).not.toHaveBeenCalled();

    const chevron = document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')!;
    act(() => chevron.click());
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining("lines[0]") }),
    );
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    expect(grid()?.textContent).toContain("Northwind Cafe");
  });

  it("is reported to the console where there is no reportError", () => {
    vi.stubGlobal("reportError", undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => root.render(app(twice)));
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.any(String) }));
  });

  it("is told apart from a bug in the grid, which leaves the host app and shows the fault", () => {
    bug.next = true;
    act(() => root.render(app(data)));
    expect(container.textContent).toContain("Host app");
    expect(document.querySelector('[data-grid-part="fault"]')).not.toBeNull();
    expect(reportError).toHaveBeenCalledExactlyOnceWith(new Error("a bug"));
  });
});

describe("a runtime the host owns", () => {
  function FirstRowToolbar({ runtime }: { runtime: GridRuntime }) {
    const { rootLevel } = useTopic(runtime, topics.grid());
    const firstRow = useTopic(runtime, topics.sequence(rootLevel))!.rows[0].id;
    const view = useTopic(runtime, topics.row(rootLevel, firstRow))!;
    return (
      <button
        data-testid="toolbar"
        onClick={() =>
          runtime.dispatch({
            do: "setDetailsExpanded",
            level: rootLevel,
            row: firstRow,
            expanded: !view.detailsExpanded,
          })
        }
      >
        {view.detailsExpanded ? "Hide lines" : "Show lines"}
      </button>
    );
  }

  // The schema is made anew on every render, as in a host that writes it inline.
  function Host({ children }: { children?: (runtime: GridRuntime) => ReactNode }) {
    const runtime = useGridRuntimeEffect(() => {
      const made = createGridRuntime({ schema: { ...schema }, defaultExpanded: "none" });
      made.dispatch({ do: "setData", data });
      return made;
    });
    if (!runtime) return null;
    return (
      <GridRuntimeProvider runtime={runtime}>
        <FirstRowToolbar runtime={runtime} />
        <GridRoot />
        {children?.(runtime)}
      </GridRuntimeProvider>
    );
  }

  const toolbar = () => document.querySelector<HTMLButtonElement>('[data-testid="toolbar"]')!;
  const chevron = () => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')!;
  const lineLevels = () => document.querySelectorAll('[data-grid-level="lines"]').length;

  it("drives the grid from a toolbar, and the toolbar from the grid", () => {
    act(() => root.render(<Host />));
    act(() => toolbar().click());
    expect(lineLevels()).toBe(1);
    expect(chevron().getAttribute("aria-expanded")).toBe("true");

    act(() => chevron().click());
    expect(lineLevels()).toBe(0);
    expect(toolbar().textContent).toBe("Show lines");
  });

  it("is never rendered after it is disposed when <Activity> hides and shows the grid", () => {
    const lives: string[] = [];
    function Probe({ runtime }: { runtime: GridRuntime }) {
      lives.push(useTopic(runtime, topics.grid()).life);
      return null;
    }
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Host>{(runtime) => <Probe runtime={runtime} />}</Host>
        <Grid schema={schema} data={data} />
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
    const runtime = createGridRuntime({ schema });
    runtime.dispatch({ do: "setData", data });
    act(() =>
      root.render(
        <GridRuntimeProvider runtime={runtime}>
          <GridRoot />
        </GridRuntimeProvider>,
      ),
    );
    expect(container.textContent).toContain("Northwind Cafe");

    act(() => runtime.dispose());
    expect(container.innerHTML).toBe("");
  });

  it("lets a host watch a topic nothing else watches", () => {
    const runtime = createGridRuntime({ schema });
    runtime.dispatch({ do: "setData", data });
    function Status() {
      const { rootLevel } = useTopic(runtime, topics.grid());
      return <output>{useTopic(runtime, topics.level(rootLevel))?.rowCount} orders</output>;
    }
    act(() => root.render(<Status />));
    expect(container.textContent).toBe("1 orders");

    act(() => void runtime.dispatch({ do: "setData", data: [] }));
    expect(container.textContent).toBe("0 orders");
  });

  it("restarts only for a new key, whatever else the host renders", () => {
    act(() => root.render(<Host key="a" />));
    act(() => toolbar().click());

    act(() => root.render(<Host key="a" />));
    expect(lineLevels()).toBe(1);

    act(() => root.render(<Host key="b" />));
    expect(lineLevels()).toBe(0);
  });
});
