// @vitest-environment happy-dom
// A grid in which one row, and one cell, can be selected at once, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  rowCheckboxes,
  text,
  topics,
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
      rowSelector: rowCheckboxes,
      childLevels: [],
      options: {},
      columns: [text({ id: "status", name: "Status", edit: "default" })],
    },
  },
};
const order = (rowKey: string) => ({ rowKey, levelName: "orders", values: { status: `status ${rowKey}` } });

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(async () => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource(["1", "2", "3"].map(order)),
    rowSelection: "single",
    cellSelection: "single",
  });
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
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const grid = () => container.querySelector<HTMLElement>('[data-testid="grid"]')!;
const row = (rowKey: string) => container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"]`)!;
const cell = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[data-col-id="status"]')!;
const checkbox = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[role="checkbox"]')!;
const selected = () => runtime.read(topics.selectedRows()).map(rowKeyOf);
const mouse = (type: string, element: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1, ...init });
  act(() => void element.dispatchEvent(event));
};

describe("a grid in which one row can be selected at once", () => {
  it("has a checkbox on each row and none in the header, whose cells stay in line with the rows", () => {
    const headerRow = container.querySelector('[data-grid-part="header-row"]')!;
    expect(headerRow.querySelector('[role="checkbox"]')).toBeNull();
    expect(headerRow.children).toHaveLength(row("1").children.length);
    mouse("mousedown", checkbox("1"));
    mouse("mousedown", checkbox("3"), { shiftKey: true });
    expect(selected()).toEqual(["3"]);
  });

  it("tells assistive technology that nothing in it can be selected beside something else", () => {
    expect(grid().getAttribute("aria-multiselectable")).toBe("false");
  });
});

describe("a grid without ranges of cells", () => {
  it("leaves a drag over its cells to the browser, which marks their text", () => {
    mouse("mousedown", cell("1"));
    const marked = document.getSelection()!;
    marked.selectAllChildren(cell("1"));
    mouse("mouseover", cell("3"));
    expect(container.querySelector('[data-in-range="true"]')).toBeNull();
    expect(document.activeElement).toBe(cell("1"));
    expect(marked.rangeCount).toBe(1);
  });

  it("moves the cursor to the cell that is pressed with Shift", () => {
    mouse("mousedown", cell("1"));
    mouse("mousedown", cell("3"), { shiftKey: true });
    expect(container.querySelector('[data-in-range="true"]')).toBeNull();
    expect(document.activeElement).toBe(cell("3"));
  });
});
