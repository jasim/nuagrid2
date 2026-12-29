// @vitest-environment happy-dom
// A range of cells as a user makes one with the pointer and with Shift, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  text,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns = [
  text({ id: "customer", name: "Customer", edit: "default" }),
  text({ id: "status", name: "Status", edit: "default" }),
];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { name: "orders", rowHeaderColumn: "none", childLevels: ["lines"], options: {}, columns },
    lines: { name: "lines", rowHeaderColumn: "none", childLevels: [], options: {}, columns: [columns[1]] },
  },
};
const order = (rowKey: string): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { customer: `Customer ${rowKey}`, status: `status ${rowKey}` },
  childLevels: { lines: [{ rowKey: `line of ${rowKey}`, levelName: "lines", values: { status: "packed" } }] },
});

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(async () => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource(["1", "2", "3", "4"].map(order)),
    areDetailsExpandedByDefault: true,
  }) as unknown as ReactGridRuntime;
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
  await act(() => runtime.whenIdle());
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const cell = (rowKey: string, colId: string) =>
  container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`)!;
/** The highlighted cells, by the text each shows. */
const highlighted = () =>
  [...container.querySelectorAll('[data-in-range="true"]')].map((each) => {
    expect(each.getAttribute("aria-selected")).toBe("true");
    return each.textContent;
  });
const mouse = (type: string, element: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1, ...init });
  act(() => void element.dispatchEvent(event));
  return event;
};
const release = (element: Element) => mouse("mouseup", element, { buttons: 0 });
const pressKey = (key: string, init: KeyboardEventInit = {}) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, ...init })));

describe("dragging over cells", () => {
  it("highlights the cells between the pressed one and the one under the pointer, down and back up", () => {
    mouse("mousedown", cell("2", "status"));
    mouse("mouseover", cell("2", "status"));
    expect(highlighted()).toEqual([]);
    mouse("mouseover", cell("4", "status"));
    expect(highlighted()).toEqual(["status 2", "status 3", "status 4"]);
    mouse("mouseover", cell("1", "customer"));
    expect(highlighted()).toEqual(["Customer 1", "status 1", "Customer 2", "status 2"]);
    expect(document.activeElement).toBe(cell("1", "customer"));
  });

  it("stops at the release of the button, and is not taken up by a press outside the grid", () => {
    mouse("mousedown", cell("2", "status"));
    mouse("mouseover", cell("3", "status"));
    release(document.body);
    mouse("mousedown", document.body);
    mouse("mouseover", cell("4", "status"));
    expect(highlighted()).toEqual(["status 2", "status 3"]);
  });

  it("leaves the range as it was over the lines of an order", () => {
    mouse("mousedown", cell("2", "status"));
    mouse("mouseover", cell("3", "status"));
    mouse("mouseover", cell("line of 3", "status"));
    expect(highlighted()).toEqual(["status 2", "status 3"]);
  });

  it("does not begin with the press that opened an editor", () => {
    mouse("mousedown", cell("2", "status"), { detail: 2 });
    mouse("mouseover", cell("3", "status"));
    expect(container.querySelector('[data-editing="true"]')).toBe(cell("2", "status"));
    expect(highlighted()).toEqual([]);
  });
});

describe("a press with Shift", () => {
  it("highlights from the cursor's cell, and marks no text on the page", () => {
    mouse("mousedown", cell("1", "status"));
    release(cell("1", "status"));
    expect(mouse("mousedown", cell("3", "status"), { shiftKey: true }).defaultPrevented).toBe(true);
    expect(highlighted()).toEqual(["status 1", "status 2", "status 3"]);
    expect(document.activeElement).toBe(cell("3", "status"));
  });

  it("is an ordinary press in another level", () => {
    mouse("mousedown", cell("1", "status"));
    mouse("mousedown", cell("line of 2", "status"), { shiftKey: true });
    expect(highlighted()).toEqual([]);
    expect(document.activeElement).toBe(cell("line of 2", "status"));
  });
});

describe("Escape", () => {
  it("ends the range, and the second time gives focus to the grid's box", () => {
    mouse("mousedown", cell("1", "status"));
    pressKey("ArrowDown", { shiftKey: true });
    expect(highlighted()).toEqual(["status 1", "status 2"]);
    pressKey("Escape");
    expect(highlighted()).toEqual([]);
    expect(document.activeElement).toBe(cell("2", "status"));
    pressKey("Escape");
    expect(document.activeElement).toBe(container.querySelector('[data-testid="grid"]'));
  });
});

describe("the keys that write to a range", () => {
  const statuses = () => ["1", "2", "3", "4"].map((rowKey) => cell(rowKey, "status").textContent);

  beforeEach(() => {
    mouse("mousedown", cell("1", "status"));
    release(cell("1", "status"));
    mouse("mousedown", cell("3", "status"), { shiftKey: true });
  });

  it("fill a column with what is typed in one editor, when Enter saves it and not when Tab leaves it", async () => {
    pressKey("x");
    pressKey("Tab");
    await act(() => runtime.whenIdle());
    expect(statuses()).toEqual(["status 1", "status 2", "x", "status 4"]);

    mouse("mousedown", cell("1", "status"));
    pressKey("ArrowDown", { shiftKey: true });
    pressKey("y");
    pressKey("Enter");
    await act(() => runtime.whenIdle());
    expect(statuses()).toEqual(["y", "y", "x", "status 4"]);
  });

  it("empty its cells with Delete", async () => {
    pressKey("Delete");
    await act(() => runtime.whenIdle());
    expect(statuses()).toEqual(["", "", "", "status 4"]);
  });
});
