// @vitest-environment happy-dom
// Opening a row by a press as a user does, through the real grid, over rows in memory.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addExpansionControl } from "./cells/ExpandableCellFrame";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridRuntimeProvider,
  NuagridRoot,
  text,
  type GridEvents,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Orders open on a press, and the lines under them do not.
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: { activatesRowsOn: ["press"] },
      columns: [
        addExpansionControl(text({ id: "number", name: "Number", edit: "none" })),
        text({
          id: "customer",
          name: "Customer",
          edit: "none",
          renderCell: ({ defaultContent }) => <a href="#customer">{defaultContent}</a>,
        }),
        text({ id: "status", name: "Status", edit: "none" }),
        text({ id: "note", name: "Note", edit: "default" }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [text({ id: "sku", name: "SKU", edit: "none" })],
    },
  },
};
const order: RowNode = {
  rowKey: "1002",
  levelName: "orders",
  values: { number: "1002", customer: "Northwind", status: "Open", note: "" },
  childLevels: { lines: [{ rowKey: "line", levelName: "lines", values: { sku: "Tea" } }] },
};

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;
let opened: GridEvents["rowActivated"][];

beforeEach(async () => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource([order]),
    areDetailsExpandedByDefault: true,
  }) as unknown as ReactGridRuntime;
  opened = [];
  runtime.on("rowActivated", (event) => opened.push(event));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>,
    ),
  );
});
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const find = (selector: string) => container.querySelector<HTMLElement>(selector)!;
const cell = (colId: string) => find(`[data-grid-part="cell"][data-col-id="${colId}"]`);
/** The button goes down and is released on `element`, and the browser then sends the click. */
async function press(element: Element, held: MouseEventInit = {}) {
  for (const type of ["mousedown", "mouseup", "click"])
    await act(async () => {
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1, ...held }));
    });
}

it("a press on a cell opens its row, once", async () => {
  await press(cell("status"));
  expect(opened).toMatchObject([{ row: { kind: "record", values: order.values }, path: createRootPath("orders") }]);
});

it("a press on a link in the cell opens no row, and one beside the link does", async () => {
  await press(find("a"));
  expect(opened).toEqual([]);
  await press(cell("customer"));
  expect(opened).toHaveLength(1);
});

it("a press with Shift, on the chevron, or in a level that does not ask for it opens nothing", async () => {
  await press(cell("status"), { shiftKey: true });
  await press(cell("sku"));
  await press(find('[data-grid-part="expand-chevron"]'));
  expect(opened).toEqual([]);
});

it("a press that marked text in the cell opens nothing", async () => {
  document.getSelection()!.selectAllChildren(cell("status"));
  await press(cell("status"));
  expect(opened).toEqual([]);
});

it("a press that opens an editor opens no row", async () => {
  await press(cell("note"), { detail: 2 });
  expect(find('[data-grid-part="editor-overlay"]')).not.toBeNull();
  expect(opened).toEqual([]);
});
