// @vitest-environment happy-dom
// Rows added and removed, as a user sees them, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createChildPath,
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  FailedWritesList,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  text,
  topics,
  type CommitResult,
  type DataSource,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";
import { RowId } from "../core/shared";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
      columns: [
        text({ id: "customer", name: "Customer", edit: "default" }),
        number({ id: "total", name: "Total", edit: "default" }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: { canCreateDrafts: true },
      columns: [
        text({ id: "item", name: "Item", edit: "default" }),
        number({ id: "qty", name: "Qty", edit: "default" }),
      ],
    },
  },
};
const ordersPath = createRootPath("orders");
const order1LinesPath = createChildPath(ordersPath, "1", "lines");
const line = (rowKey: string, item: string): RowNode => ({ rowKey, levelName: "lines", values: { item, qty: 1 } });
const orders: RowNode[] = [
  {
    rowKey: "1",
    levelName: "orders",
    values: { customer: "Northwind", total: 529 },
    childLevels: { lines: [line("a", "Kettle"), line("b", "Grinder")] },
  },
  { rowKey: "2", levelName: "orders", values: { customer: "Contoso", total: 80 } },
];

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;
/** Answers the commit that is out: with what the rows in memory make of it, or with `result`. */
let answer: (result?: CommitResult) => Promise<void>;

beforeEach(() => {
  const source = createInMemoryDataSource(orders);
  const commit: DataSource["commit"] = (path, operations) =>
    new Promise((resolve) => {
      answer = (result) => act(async () => resolve(result ? [result] : source.commit(path, operations)));
    });
  runtime = createGridRuntime({ schema, dataSource: { ...source, commit }, areDetailsExpandedByDefault: false });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
        <aside>
          <FailedWritesList runtime={runtime} />
        </aside>
      </GridRuntimeProvider>,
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
const customers = () => rows().map((row) => cellOf(row, "customer").textContent);
const pressOn = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })));
const pressKey = (key: string) =>
  act(() =>
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );
/** The open editor's text becoming `value`, as the browser says it after typing. */
const type = (value: string) =>
  act(() => {
    const input = document.activeElement as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });

const REFUSED: CommitResult = { kind: "refused", reason: "The order is locked" };
/** How the row's save stands, as the user sees it: its mark and its tooltip. */
const markOf = (row: HTMLElement) => [row.dataset.rowStatus, row.title];
const isEditable = (row: HTMLElement) => cellOf(row, "total").dataset.editable === "true";
const failedSaves = () =>
  [...container.querySelectorAll("aside li")].map((item) =>
    [...item.querySelectorAll("span")].map(({ textContent }) => textContent),
  );
const clickInList = (label: string) =>
  act(() =>
    [...container.querySelectorAll<HTMLElement>("aside button")].find((each) => each.textContent === label)!.click(),
  );

describe("a new row typed into the blank row", () => {
  it("keeps focus on its cell when it is saved, though its element is another one then", async () => {
    pressOn(cellOf(rows()[2], "customer"));
    pressKey("F");
    type("Fabrikam");
    pressKey("Enter");
    pressKey("ArrowUp");
    const newRow = rows()[2];
    expect(document.activeElement).toBe(cellOf(newRow, "customer"));

    await answer();
    expect(customers()).toEqual(["Northwind", "Contoso", "Fabrikam", ""]);
    const savedRow = rows()[2];
    expect(savedRow).not.toBe(newRow);
    expect(newRow.isConnected).toBe(false);
    expect(document.activeElement).toBe(cellOf(savedRow, "customer"));
    expect(runtime.read(topics.cursor())).toEqual({
      at: "cell",
      rowId: RowId.createForEntity(ordersPath, "new-1"),
      colId: "customer",
    });

    pressKey("ArrowUp");
    expect(document.activeElement).toBe(cellOf(rows()[1], "customer"));
  });

  it("is marked and read-only while it is saved, and says why it was not, takes edits again and is retried", async () => {
    pressOn(cellOf(rows()[2], "customer"));
    expect(isEditable(rows()[2])).toBe(true);
    expect(markOf(rows()[2])).toEqual([undefined, ""]);
    pressKey("F");
    type("Fabrikam");
    pressKey("Enter");
    expect(rows().map((row) => row.dataset.rowKind)).toEqual(["record", "record", "draft", "draft"]);
    expect(markOf(rows()[2])).toEqual(["saving", ""]);
    expect(isEditable(rows()[2])).toBe(false);

    await answer(REFUSED);
    expect(markOf(rows()[2])).toEqual(["refused", "Not saved: The order is locked"]);
    expect(isEditable(rows()[2])).toBe(true);
    expect(failedSaves()).toEqual([["Orders", "New row · Customer: Fabrikam", "Not saved: The order is locked"]]);

    clickInList("Retry");
    expect(markOf(rows()[2])).toEqual(["saving", ""]);
    expect(failedSaves()).toEqual([]);
    await answer();
    expect(markOf(rows()[2])).toEqual([undefined, ""]);
    expect(customers()).toEqual(["Northwind", "Contoso", "Fabrikam", ""]);
  });
});

describe("a removed row", () => {
  it("stays, marked and read-only, until it is gone from the data source, and then focus goes to the next row", async () => {
    pressOn(cellOf(rows()[0], "customer"));
    act(() => void runtime.removeRows(ordersPath, ["1"]));
    expect(customers()).toEqual(["Northwind", "Contoso", ""]);
    expect(markOf(rows()[0])).toEqual(["saving", ""]);
    expect(isEditable(rows()[0])).toBe(false);
    expect(document.activeElement).toBe(cellOf(rows()[0], "customer"));

    await answer();
    expect(customers()).toEqual(["Contoso", ""]);
    expect(document.activeElement).toBe(cellOf(rows()[0], "customer"));
  });

  it("is as it was when the remove is refused, but for a mark that says why, which Cancel edit takes away", async () => {
    act(() => void runtime.removeRows(ordersPath, ["1"]));
    await answer(REFUSED);
    expect(markOf(rows()[0])).toEqual(["refused", "Not removed: The order is locked"]);
    expect(isEditable(rows()[0])).toBe(true);
    expect(failedSaves()).toEqual([["Orders", "Remove Northwind", "Not removed: The order is locked"]]);

    clickInList("Cancel edit");
    expect(markOf(rows()[0])).toEqual([undefined, ""]);
    expect(failedSaves()).toEqual([]);
  });
});

describe("the list of failed saves", () => {
  it("has those of a level that was collapsed, with the row it is under, and retries them there", async () => {
    const order1 = RowId.createForEntity(ordersPath, "1");
    const setExpanded = (isExpanded: boolean) =>
      act(() => void runtime.dispatch({ do: "setDetailsExpanded", rowId: order1, isExpanded }));
    setExpanded(true);
    act(() => void runtime.writeCells(order1LinesPath, [{ rowKey: "a", colId: "qty", value: 9 }]));
    await answer({ kind: "unclear", reason: new Error("The connection dropped") });
    act(() => void runtime.removeRows(order1LinesPath, ["b"]));
    await answer(REFUSED);
    setExpanded(false);
    expect(container.querySelector('[data-grid-level="lines"]')).toBeNull();
    expect(failedSaves()).toEqual([
      ["Lines of Northwind", "Kettle · Qty: 9", "Couldn't confirm this was saved: The connection dropped"],
      ["Lines of Northwind", "Remove Grinder", "Not removed: The order is locked"],
    ]);

    clickInList("Retry");
    await answer();
    expect(failedSaves().map(([, what]) => what)).toEqual(["Remove Grinder"]);
    setExpanded(true);
    expect(
      container.querySelector('[data-grid-level="lines"] [data-row-key="a"] [data-col-id="qty"]')!.textContent,
    ).toBe("9");
  });

  it("is drawn by the host's component alone: a grid without it draws none", async () => {
    act(() =>
      root.render(
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot />
        </GridRuntimeProvider>,
      ),
    );
    act(() => void runtime.removeRows(ordersPath, ["1"]));
    await answer(REFUSED);
    expect(container.querySelector('[data-grid-part="failed-writes"]')).toBeNull();
  });
});
