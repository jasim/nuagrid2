// @vitest-environment happy-dom
// Rows in groups as a user sees them, through the real grid, over flat rows in memory that a host lays out.
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridRuntimeProvider,
  layOutByGroups,
  levelNameOf,
  NuagridRoot,
  number,
  text,
  addExpansionControl,
  type ColumnSchema,
  type DataSource,
  type GridSchema,
  type InMemoryDataSource,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const status = text({ id: "status", name: "Status", edit: "default" });
const columns: readonly ColumnSchema[] = [
  addExpansionControl(text({ id: "number", name: "Order", aggregate: "count" })),
  status,
  text({ id: "tracking", name: "Tracking number", edit: "default" }),
  number({ id: "total", name: "Total", aggregate: "sum" }),
  number({ id: "freight", name: "Freight", aggregate: "average" }),
  { id: "print", name: "", renderCell: ({ row }) => <button type="button">Print {String(row.values.number)}</button> },
];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { name: "orders", childLevels: ["lines"], options: {}, columns },
    lines: {
      name: "lines",
      childLevels: [],
      options: {},
      columns: [text({ id: "sku", name: "SKU" })],
    },
  },
};
const ordersPath = createRootPath("orders");
const order = (rowKey: string, statusText: string, total: number): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { number: `Order ${rowKey}`, status: statusText, tracking: "", total, freight: total / 10 },
  childLevels: { lines: [{ rowKey: "bean", levelName: "lines", values: { sku: `Beans of ${rowKey}` } }] },
});
const orders = [order("1", "Pending", 10), order("2", "Pending", 20), order("3", "Shipped", 1200)];

let container: HTMLDivElement;
let root: Root;
let flat: InMemoryDataSource;
let runtime: ReactGridRuntime;

const groupedByStatus = (): DataSource => ({
  ...flat,
  fetch: (request) => {
    const { nodes } = flat.fetch(request);
    // The lines of an order have no status to group by.
    return { nodes: levelNameOf(request.path) === "orders" ? layOutByGroups(nodes, [status], columns) : nodes };
  },
});
/** The same, where a save is answered once `answerSaves` is called. */
function holdSaves(dataSource: DataSource) {
  let answerSaves = () => {};
  const whenSavesAnswered = new Promise<void>((resolve) => (answerSaves = resolve));
  const commit: DataSource["commit"] = async (path, operations) => {
    await whenSavesAnswered;
    return dataSource.commit!(path, operations);
  };
  return { dataSource: { ...dataSource, commit }, answerSaves };
}
function mountGrid(dataSource: DataSource) {
  runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: false });
  act(() =>
    root.render(
      <StrictMode>
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>
      </StrictMode>,
    ),
  );
}

beforeEach(() => {
  flat = createInMemoryDataSource(orders);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const cellOf = (row: HTMLElement, colId: string) => row.querySelector<HTMLElement>(`[data-col-id="${colId}"]`)!;
/** The headings and orders from the top down, without the lines under them. */
const rows = () =>
  [...container.querySelectorAll<HTMLElement>('[data-grid-part="row"]')].filter((row) => cellOf(row, "number"));
const names = () => rows().map((row) => cellOf(row, "number").textContent);
const rowOf = (name: string) => rows().find((row) => cellOf(row, "number").textContent === name)!;
const chevronOf = (name: string) => rowOf(name).querySelector('[data-grid-part="expand-chevron"]')!;
const pressOn = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })));
const pressKey = (key: string) =>
  act(() =>
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );
/** Types `text` into the focused editor as a browser does: each character goes in place of what is selected. */
function type(text: string) {
  for (const character of text)
    act(() => {
      const input = document.activeElement as HTMLInputElement;
      const valueDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
      const [start, end] = [input.selectionStart!, input.selectionEnd!];
      valueDescriptor.set!.call(input, input.value.slice(0, start) + character + input.value.slice(end));
      input.setSelectionRange(start + 1, start + 1);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
}

describe("rows in groups on screen", () => {
  it("shows a heading's label, count and totals, and nothing in its other cells", () => {
    mountGrid(groupedByStatus());
    expect(names()).toEqual(["Pending(2)", "Order 1", "Order 2", "Shipped(1)", "Order 3"]);
    const textOf = (name: string) => columns.map(({ id }) => cellOf(rowOf(name), id).textContent);
    expect(textOf("Pending(2)")).toEqual(["Pending(2)", "", "", "30", "1.5", ""]);
    expect(cellOf(rowOf("Order 1"), "print").textContent).toBe("Print Order 1");
    expect(rowOf("Pending(2)").querySelectorAll('[data-editable="true"]')).toHaveLength(0);
    expect(rows().map((row) => row.getAttribute("aria-level"))).toEqual(["1", "2", "2", "1", "2"]);
  });

  it("collapses a group from any cell of its heading, by Enter and by Space, and by its control", () => {
    mountGrid(groupedByStatus());
    const collapsed = ["Pending(2)", "Shipped(1)", "Order 3"];
    for (const toggle of [() => pressKey("Enter"), () => pressKey(" "), () => pressOn(chevronOf("Pending(2)"))]) {
      pressOn(cellOf(rowOf("Pending(2)"), "tracking"));
      toggle();
      expect(names()).toEqual(collapsed);
      toggle();
      expect(names()).toHaveLength(5);
    }
  });

  it("puts focus on the heading when the group that holds the cursor collapses", () => {
    mountGrid(groupedByStatus());
    pressOn(chevronOf("Order 3"));
    pressOn(container.querySelector('[data-col-id="sku"][role="gridcell"]')!);
    expect(document.activeElement!.textContent).toBe("Beans of 3");
    pressOn(chevronOf("Shipped(1)"));
    expect(rowOf("Shipped(1)").contains(document.activeElement)).toBe(true);
    expect(container.textContent).not.toContain("Beans of 3");
    pressOn(chevronOf("Shipped(1)"));
    expect(container.textContent).toContain("Beans of 3");
  });

  it("sums highlighted orders once, where headings show their sum and where they show their average", () => {
    mountGrid(groupedByStatus());
    const sumFrom = (firstName: string, lastName: string, colId: string) => {
      pressOn(cellOf(rowOf(firstName), colId));
      const init = { bubbles: true, cancelable: true, button: 0, shiftKey: true };
      act(() => cellOf(rowOf(lastName), colId).dispatchEvent(new MouseEvent("mousedown", init)));
      return container.querySelector('[data-grid-part="range-sum-value"]')?.textContent;
    };
    expect(sumFrom("Pending(2)", "Order 3", "total")).toBe("1,230");
    expect(sumFrom("Pending(2)", "Order 3", "freight")).toBe("123");

    pressOn(chevronOf("Pending(2)"));
    expect(names()).toEqual(["Pending(2)", "Shipped(1)", "Order 3"]);
    expect(sumFrom("Pending(2)", "Order 3", "total")).toBe("1,230");

    pressOn(chevronOf("Shipped(1)"));
    expect(names()).toEqual(["Pending(2)", "Shipped(1)"]);
    expect(sumFrom("Pending(2)", "Shipped(1)", "total")).toBe("1,230");
  });
});

describe("a status set to Shipped, then Tab and a tracking number typed while the save is out", () => {
  async function typeStatusThenTracking(dataSource: DataSource, isShippedExpanded: boolean) {
    const held = holdSaves(dataSource);
    mountGrid(held.dataSource);
    if (!isShippedExpanded) pressOn(chevronOf("Shipped(1)"));
    pressOn(cellOf(rowOf("Order 1"), "status"));
    pressKey("S");
    type("hipped");
    pressKey("Tab");
    type("1Z9");
    await act(async () => {
      held.answerSaves();
      await runtime.whenIdle();
    });
    expect(document.activeElement).toBe(cellOf(rowOf("Order 1"), "tracking").querySelector("input"));
    type("99AA1");
    pressKey("Tab");
    await act(() => runtime.whenIdle());
  }
  const saved = () => {
    const { nodes } = flat.fetch({ path: ordersPath });
    return layOutByGroups(nodes, []).map(({ values }) => `${values.status} ${values.tracking}`);
  };

  it.each([
    ["expanded", true],
    ["collapsed", false],
  ])("is saved whole on that order, which goes to Shipped, that was %s", async (_, isShippedExpanded) => {
    await typeStatusThenTracking(groupedByStatus(), isShippedExpanded);
    expect(saved()).toEqual(["Shipped 1Z999AA1", "Pending ", "Shipped "]);
    expect(names()).toEqual(["Pending(1)", "Order 2", "Shipped(2)", "Order 1", "Order 3"]);
  });

  it("is saved whole on that order where it was, when the data source does not report its saves", async () => {
    const { subscribeRowsChanged: _, ...unreported } = groupedByStatus();
    await typeStatusThenTracking(unreported, true);
    expect(saved()).toEqual(["Shipped 1Z999AA1", "Pending ", "Shipped "]);
    expect(names()).toEqual(["Pending(2)", "Order 1", "Order 2", "Shipped(1)", "Order 3"]);
  });
});
