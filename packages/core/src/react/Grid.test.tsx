// @vitest-environment happy-dom
import { StrictMode, act } from "react";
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
  type GridRuntime,
  type GridSchema,
  type TreeNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Watches the real runtimes: which are live, and whether a grid was still on
// the page when its runtime was disposed.
const runtimes = vi.hoisted(() => ({ live: new Set<{ dispatch: (command: never) => unknown }>(), disposedWhileDrawn: 0 }));
vi.mock("../shell", async (importOriginal) => {
  const shell = await importOriginal<typeof import("../shell")>();
  const createGridRuntime: typeof shell.createGridRuntime = (options) => {
    const runtime: ReturnType<typeof shell.createGridRuntime> = shell.createGridRuntime({
      ...options,
      onDispose: () => {
        runtimes.live.delete(runtime);
        if (document.querySelector('[data-testid="grid"]')) runtimes.disposedWhileDrawn++;
      },
    });
    runtimes.live.add(runtime);
    return runtime as never;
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
        withRowExpansionColumn(
          identifier({ id: "number", name: "Order", width: { min: 132, max: 148 } }),
        ),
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
    const chevron = document.querySelector<HTMLButtonElement>(
      '[data-grid-part="expand-chevron"]',
    );
    expect(chevron).not.toBeNull();

    act(() => chevron?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);

    act(() => chevron?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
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
    act(() => root.render(<Grid schema={schema} data={data} />));
    act(() =>
      root.render(
        <Grid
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

  it("starts over from defaultExpanded when the schema is replaced", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));
    act(() => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);

    act(() => root.render(<Grid schema={{ ...schema }} data={data} />));
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
  });

  it("keeps one live runtime while mounted and none after, and never draws a disposed one", () => {
    const strictGrid = (gridSchema: GridSchema) => (
      <StrictMode>
        <Grid schema={gridSchema} data={data} />
      </StrictMode>
    );
    act(() => root.render(strictGrid(schema)));
    expect(runtimes.live.size).toBe(1);

    act(() => root.render(strictGrid({ ...schema })));
    expect(runtimes.live.size).toBe(1);

    act(() => root.render(null));
    expect(runtimes.live.size).toBe(0);
    expect(runtimes.disposedWhileDrawn).toBe(0);
  });

  it("replaces a faulted grid with an error, and survives new data after it", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));
    const [runtime] = runtimes.live as Set<GridRuntime>;
    const rowWithoutKey: TreeNode = { rowKey: "", levelName: "orders", columns: {} };
    act(() => {
      expect(() => runtime.dispatch({ do: "setData", structure: schema, data: [rowWithoutKey] })).toThrow(/rowKey/);
    });
    expect(document.querySelector('[data-testid="grid"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();

    act(() => root.render(<Grid schema={schema} data={[...data]} />));
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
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
        onClick={() => runtime.dispatch({ do: "toggleDetails", level: rootLevel, row: firstRow })}
      >
        {view.detailsExpanded ? "Hide lines" : "Show lines"}
      </button>
    );
  }

  // The schema is made anew on every render, as in a host that writes it inline.
  function Host({ customer }: { customer: string }) {
    const runtime = useGridRuntimeEffect(
      () => createGridRuntime({ schema: { ...schema }, data, defaultExpanded: "none" }),
      [customer],
    );
    if (!runtime) return null;
    return (
      <GridRuntimeProvider runtime={runtime}>
        <FirstRowToolbar runtime={runtime} />
        <GridRoot />
      </GridRuntimeProvider>
    );
  }

  const toolbar = () => document.querySelector<HTMLButtonElement>('[data-testid="toolbar"]')!;
  const chevron = () => document.querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]')!;
  const lineLevels = () => document.querySelectorAll('[data-grid-level="lines"]').length;

  it("drives the grid from a toolbar, and the toolbar from the grid", () => {
    act(() => root.render(<Host customer="a" />));
    act(() => toolbar().click());
    expect(lineLevels()).toBe(1);
    expect(chevron().getAttribute("aria-expanded")).toBe("true");

    act(() => chevron().click());
    expect(lineLevels()).toBe(0);
    expect(toolbar().textContent).toBe("Show lines");
  });

  it("lets a host watch a topic nothing else watches", () => {
    const runtime = createGridRuntime({ schema, data });
    function Status() {
      const { rootLevel } = useTopic(runtime, topics.grid());
      return <output>{useTopic(runtime, topics.level(rootLevel))?.rowCount} orders</output>;
    }
    act(() => root.render(<Status />));
    expect(container.textContent).toBe("1 orders");

    act(() => void runtime.dispatch({ do: "setData", structure: schema, data: [] }));
    expect(container.textContent).toBe("0 orders");
  });

  it("restarts only when the host's deps change, whatever else it renders", () => {
    act(() => root.render(<Host customer="a" />));
    act(() => toolbar().click());

    act(() => root.render(<Host customer="a" />));
    expect(lineLevels()).toBe(1);

    act(() => root.render(<Host customer="b" />));
    expect(lineLevels()).toBe(0);
  });
});
