// @vitest-environment happy-dom
// A host that draws its rows as cards, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  currency,
  GridRuntimeProvider,
  NuagridRoot,
  text,
  type GridPresentation,
  type GridSchema,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: { activatesRowsOn: ["press"] },
      columns: [
        { ...text({ id: "customer", name: "Customer", edit: "default" }), cardPlace: "title" },
        { ...currency({ id: "total", name: "Total", edit: "default" }), cardPlace: "corner" },
        text({ id: "note", name: "Note", edit: "default" }),
      ],
    },
    lines: {
      name: "lines",
      label: "Order lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [text({ id: "product", name: "Product" })],
    },
  },
};
const orders: RowNode[] = [
  {
    rowKey: "1",
    levelName: "orders",
    values: { customer: "Asha Traders", total: 120, note: "Call first" },
    childLevels: { lines: [{ rowKey: "a", levelName: "lines", values: { product: "Lamp" } }] },
  },
];

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(() => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource(orders),
    areDetailsExpandedByDefault: true,
  }) as unknown as ReactGridRuntime;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  runtime.dispose();
  container.remove();
});

async function draw(presentation: GridPresentation): Promise<void> {
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot presentation={presentation} />
      </GridRuntimeProvider>,
    ),
  );
}

const cellOf = (colId: string) =>
  container.querySelector<HTMLElement>(`[data-grid-part="cell"][data-col-id="${colId}"]`)!;

/** A press; the second one of a double press has a `clickCount` of 2. */
async function press(element: Element, clickCount = 1): Promise<void> {
  const init = { bubbles: true, cancelable: true, button: 0, detail: clickCount };
  await act(async () => void element.dispatchEvent(new MouseEvent("mousedown", init)));
  await act(async () => void element.dispatchEvent(new MouseEvent("click", init)));
}

describe("rows drawn as cards", () => {
  it("have no column headers, and the rows under a row keep their heading", async () => {
    await draw("cards");
    expect(container.querySelector('[role="columnheader"][data-col-id]')).toBeNull();
    expect(container.textContent).toContain("Order lines");
    expect(container.textContent).toContain("Lamp");
  });

  it("are opened by a press on a card, as a row of a table is", async () => {
    await draw("cards");
    const opened: unknown[] = [];
    runtime.on("rowActivated", ({ row }) => opened.push(row.values.customer));
    await press(cellOf("note"));
    expect(opened).toEqual(["Asha Traders"]);
  });

  it("keep an open editor and its text when the user turns the phone", async () => {
    await draw("cards");
    await press(cellOf("note"));
    await press(cellOf("note"), 2);
    const editor = cellOf("note").querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(editor, "Call at five");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await draw("tabular");

    expect(container.querySelector('[role="columnheader"][data-col-id="note"]')).not.toBeNull();
    expect(cellOf("note").querySelector("input")).toBe(editor);
    expect(editor.value).toBe("Call at five");
  });
});
