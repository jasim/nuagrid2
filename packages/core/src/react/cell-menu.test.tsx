// @vitest-environment happy-dom
// The menu of a cell as a user opens it with the right button, through the real grid over rows in memory.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridMenuItem,
  GridMenuLinkItem,
  GridMenuSeparator,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  rowsBetween,
  select,
  text,
  topics,
  type CellMenuItemsRenderer,
  type GridSchema,
  type ReactGridRuntime,
} from "./index";
import { rowKeyOf } from "../index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "customer", name: "Customer", edit: "default" }),
        select({ id: "status", name: "Status", options: [{ value: "sent", label: "Shipped" }] }),
        number({ id: "amount", name: "Amount", edit: "default" }),
      ],
    },
  },
};
const path = createRootPath("orders");
const order = (rowKey: string, customer: string, amount: number) => ({
  rowKey,
  levelName: "orders",
  values: { customer, status: "sent", amount },
});

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;
const addNote = vi.fn<(rowKey: string) => void>();
const renderCellMenuItems = vi.fn<CellMenuItemsRenderer>();

beforeEach(async () => {
  addNote.mockReset();
  renderCellMenuItems.mockReset().mockImplementation(({ row, column }) => (
    <>
      <GridMenuSeparator />
      <GridMenuLinkItem href={`#order-${rowKeyOf(row.id)}`}>Open order</GridMenuLinkItem>
      <GridMenuItem onClick={() => addNote(rowKeyOf(row.id))}>Add a note on {column.name}</GridMenuItem>
    </>
  ));
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource([order("1", "Ann", 10), order("2", "Bo", 20), order("3", "Cy", 30)]),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot renderCellMenuItems={renderCellMenuItems} />
      </GridRuntimeProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
  vi.restoreAllMocks();
});

const rowIdAt = (position: number) => rowsBetween(runtime.read(topics.listedRows(path))!, position, position + 1)[0].id;
const cellAt = (position: number, colId: string) =>
  container
    .querySelectorAll('[data-grid-part="row"]')
    [position].querySelector<HTMLElement>(`[data-col-id="${colId}"]`)!;
const cursor = () => {
  const location = runtime.read(topics.cursor());
  return location.at === "cell" ? [rowKeyOf(location.rowId), location.colId] : null;
};
/** Presses the right button, or a finger long. Returns whether the browser's own menu opens. */
async function openMenuOn(element: Element, pointerType = "mouse"): Promise<boolean> {
  const event = new PointerEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, pointerType });
  await act(async () => void element.dispatchEvent(event));
  return !event.defaultPrevented;
}
const menu = () => document.querySelector('[role="menu"]');
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const itemNamed = (name: string) => menuItems().find(({ textContent }) => textContent === name)!;
const choose = (name: string) => act(async () => itemNamed(name).click());
async function copiedText(write: ReturnType<typeof vi.fn<Clipboard["write"]>>): Promise<string> {
  return (await write.mock.calls[0][0][0].getType("text/plain")).text();
}

describe("a right click on a cell", () => {
  it("moves the cursor to the cell, and offers the copies and the host's items for it", async () => {
    expect(await openMenuOn(cellAt(1, "amount"))).toBe(false);
    expect(cursor()).toEqual(["2", "amount"]);
    expect(menuItems().map(({ textContent }) => textContent)).toEqual([
      "Copy",
      "Copy with headers",
      "Open order",
      "Add a note on Amount",
    ]);
    expect(itemNamed("Open order").getAttribute("href")).toBe("#order-2");
    await choose("Add a note on Amount");
    expect(addNote).toHaveBeenCalledWith("2");
    await vi.waitFor(() => expect(menu()).toBeNull());
  });

  it("copies the whole range when it is inside it, with the names of the columns above the values", async () => {
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    act(() => {
      runtime.dispatch({ do: "moveCursor", to: { rowId: rowIdAt(0), colId: "status" } });
      runtime.dispatch({ do: "extendRange", rowId: rowIdAt(1), colId: "amount" });
    });
    // As the browser does when the button goes down on a cell.
    act(() => cellAt(0, "amount").focus());
    await openMenuOn(cellAt(0, "amount"));
    await choose("Copy with headers");
    expect(await copiedText(write)).toBe("Status\tAmount\nShipped\t10\nShipped\t20\n");
    await vi.waitFor(() => expect(document.activeElement).toBe(cellAt(1, "amount")));
  });

  it("copies the cell it is on when it is outside the range, as Ctrl+C would", async () => {
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    act(() => {
      runtime.dispatch({ do: "moveCursor", to: { rowId: rowIdAt(0), colId: "status" } });
      runtime.dispatch({ do: "extendRange", rowId: rowIdAt(1), colId: "amount" });
    });
    await openMenuOn(cellAt(2, "customer"));
    await choose("Copy");
    expect(await copiedText(write)).toBe("Cy\n");
  });

  it("opens the browser's menu on a header, in an open editor, and where a finger pressed long", async () => {
    expect(await openMenuOn(container.querySelector('[data-grid-part="header-cell"]')!)).toBe(true);
    expect(await openMenuOn(cellAt(0, "customer"), "touch")).toBe(true);
    await act(async () => void runtime.openEdit({ kind: "enter" }, { rowId: rowIdAt(0), colId: "customer" }));
    expect(await openMenuOn(container.querySelector('[data-grid-part="editor-overlay"] input')!)).toBe(true);
    expect(menu()).toBeNull();
    expect(renderCellMenuItems).not.toHaveBeenCalled();
  });

  it("opens no menu while the editor of another cell holds text that is no number", async () => {
    await act(async () => void runtime.openEdit({ kind: "enter" }, { rowId: rowIdAt(0), colId: "amount" }));
    const input = container.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ten");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(await openMenuOn(cellAt(1, "customer"))).toBe(false);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(input);
  });
});
