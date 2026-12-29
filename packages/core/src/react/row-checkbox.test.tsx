// @vitest-environment happy-dom
// Rows as a user selects them with their checkboxes, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  text,
  topics,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";
import { levelPathOf } from "../index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns = [text({ id: "status", name: "Status", edit: "default" })];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "empty-selectable-cell",
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
      columns,
    },
    lines: { name: "lines", rowHeaderColumn: "none", childLevels: [], options: {}, columns },
  },
};
const order = (rowKey: string): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { status: `status ${rowKey}` },
  childLevels: { lines: [{ rowKey: `line of ${rowKey}`, levelName: "lines", values: { status: "packed" } }] },
});
const subtotal: RowNode = { rowKey: "sub", levelName: "orders", values: { status: "2 orders" }, kind: "summary" };

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(async () => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource([order("1"), order("2"), subtotal, order("3"), order("4")]),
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

const row = (rowKey: string) => container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"]`)!;
const checkboxOf = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[role="checkbox"]')!;
const headerCheckbox = () => container.querySelector<HTMLElement>('[data-grid-part="header-row"] [role="checkbox"]')!;
const isChecked = (checkbox: Element) => checkbox.getAttribute("aria-checked") === "true";
/** The keys of the rows that are drawn as selected, each with its checkbox on. */
const selected = () =>
  [...container.querySelectorAll('[data-row-selected="true"]')].map((each) => {
    expect(each.getAttribute("aria-selected")).toBe("true");
    expect(isChecked(each.querySelector('[role="checkbox"]')!)).toBe(true);
    return each.getAttribute("data-row-key");
  });
const press = (element: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1, ...init });
  act(() => void element.dispatchEvent(event));
};

describe("the checkbox of a row", () => {
  it("stands on each row that can be selected, in a level that asks for it, and keeps every row's columns in line", () => {
    const rows = [...container.querySelectorAll('[data-grid-depth="0"] > [data-grid-part="body"] > [data-row-key]')];
    expect(rows.map((each) => each.querySelector('[role="checkbox"]') !== null)).toEqual([
      true,
      true,
      false,
      true,
      true,
      false,
    ]);
    for (const each of rows) expect(each.children).toHaveLength(2);
    expect(row("line of 1").children).toHaveLength(1);
  });

  it("selects and deselects its row, and leaves the cursor and the focus where they are", () => {
    const cell = row("1").querySelector<HTMLElement>('[data-grid-part="cell"]')!;
    press(cell);
    press(checkboxOf("2"));
    press(checkboxOf("4"));
    expect(selected()).toEqual(["2", "4"]);
    expect(document.activeElement).toBe(cell);
    press(checkboxOf("2"));
    expect(selected()).toEqual(["4"]);
  });

  it("selects with Shift every row from the last one selected, up or down, passing over a subtotal", () => {
    press(checkboxOf("3"));
    press(checkboxOf("1"), { shiftKey: true });
    expect(selected()).toEqual(["1", "2", "3"]);
    press(checkboxOf("4"), { shiftKey: true });
    expect(selected()).toEqual(["1", "2", "3", "4"]);
  });

  it("selects its row alone with Shift when the last one selected is no longer so", () => {
    press(checkboxOf("1"));
    press(checkboxOf("1"));
    press(checkboxOf("3"), { shiftKey: true });
    expect(selected()).toEqual(["3"]);
  });
});

describe("the checkbox of the header", () => {
  it("selects every row of the level, is on when all are selected, and then deselects them", () => {
    expect(isChecked(headerCheckbox())).toBe(false);
    press(checkboxOf("1"));
    expect(isChecked(headerCheckbox())).toBe(false);
    press(headerCheckbox());
    expect(selected()).toEqual(["1", "2", "3", "4"]);
    expect(isChecked(headerCheckbox())).toBe(true);
    press(headerCheckbox());
    expect(selected()).toEqual([]);
    expect(isChecked(headerCheckbox())).toBe(false);
  });

  it("goes off when a row comes that is not selected", () => {
    press(headerCheckbox());
    const [path] = runtime.read(topics.selectedRows()).map(levelPathOf);
    act(() => void runtime.dispatch({ do: "addDraft", path, values: { status: "new" } }));
    expect(isChecked(headerCheckbox())).toBe(false);
  });
});
