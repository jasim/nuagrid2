// @vitest-environment happy-dom
// Rows that the user selects without checkboxes: by a press with Cmd, and with a control of the host's own.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  text,
  topics,
  type LevelSchema,
  type ReactGridRuntime,
} from "./index";
import { rowKeyOf } from "../index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = (rowKey: string) => ({ rowKey, levelName: "orders", values: { status: `status ${rowKey}` } });

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

/** Draws three orders in a level that has `level` besides its column. */
async function draw(level: Partial<LevelSchema>) {
  const status = text({
    id: "status",
    name: "Status",
    edit: "default",
    renderCell: ({ value }) => <a href="#order">{String(value)}</a>,
  });
  const orders = { name: "orders", childLevels: [], options: {}, columns: [status], ...level };
  runtime = createGridRuntime({
    schema: { rootLevelName: "orders", levels: { orders } },
    dataSource: createInMemoryDataSource(["1", "2", "3"].map(order)),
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
}
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const row = (rowKey: string) => container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"]`)!;
const cell = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[data-col-id="status"]')!;
const headerRow = () => container.querySelector('[data-grid-part="header-row"]')!;
/** The keys of the rows that are drawn as selected, which are those that the runtime says are. */
const selected = () => {
  const drawn = [...container.querySelectorAll('[data-row-selected="true"]')].map((each) =>
    each.getAttribute("data-row-key"),
  );
  expect(drawn).toEqual(runtime.read(topics.selectedRows()).map(rowKeyOf));
  return drawn;
};
const press = (element: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1, ...init });
  act(() => void element.dispatchEvent(event));
};

describe("a level without a row selector", () => {
  it("has nothing before its columns, and its rows are selected by a press with Cmd, which leaves the cursor and the focus", async () => {
    await draw({});
    expect(row("1").children).toHaveLength(1);
    expect(headerRow().children).toHaveLength(1);
    press(cell("2"));
    press(cell("1"), { metaKey: true });
    press(cell("3"), { metaKey: true });
    expect(selected()).toEqual(["1", "3"]);
    expect(document.activeElement).toBe(cell("2"));
    press(cell("1"), { metaKey: true });
    expect(selected()).toEqual(["3"]);
    press(cell("1"), { metaKey: true, shiftKey: true });
    expect(selected()).toEqual(["1", "2", "3"]);
  });

  it("leaves a press with Cmd on a link to the browser, which opens the link", async () => {
    await draw({});
    press(row("1").querySelector("a")!, { metaKey: true });
    expect(selected()).toEqual([]);
  });

  it("moves the cursor by a press with Cmd where its rows cannot be selected", async () => {
    await draw({ options: { areRowsSelectable: false } });
    press(cell("2"), { metaKey: true });
    expect(selected()).toEqual([]);
    expect(document.activeElement).toBe(cell("2"));
  });
});

describe("a level with a row selector of the host's own", () => {
  const rowSelector: LevelSchema["rowSelector"] = {
    renderInRow: ({ row, isSelected }) => (
      <i data-testid="star">{`${String(row.values.status)} ${isSelected ? "on" : "off"}`}</i>
    ),
  };
  const star = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[data-testid="star"]')!;

  it("draws the host's control and no checkbox, and a press anywhere in its cell selects the row", async () => {
    await draw({ rowSelector });
    expect(container.querySelector('[role="checkbox"]')).toBeNull();
    expect(star("2").textContent).toBe("status 2 off");
    press(star("2"));
    press(star("3").parentElement!);
    expect(selected()).toEqual(["2", "3"]);
    expect(star("2").textContent).toBe("status 2 on");
  });

  it("has an empty cell in the header, in line with the rows, where a press selects nothing", async () => {
    await draw({ rowSelector });
    expect(headerRow().children).toHaveLength(row("1").children.length);
    press(headerRow().children[0]);
    expect(selected()).toEqual([]);
  });

  it("draws nothing of it in a level whose rows cannot be selected", async () => {
    await draw({ rowSelector, options: { areRowsSelectable: false } });
    expect(row("1").children).toHaveLength(1);
  });
});
