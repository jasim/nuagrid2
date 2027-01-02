// @vitest-environment happy-dom
// The widths of columns as a person drags their edges, through the real grid over rows in
// memory. The test DOM has no layout, so the width a drag starts from is given, and a double
// press, which measures, is not tested here.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  text,
  topics,
  type GridSchema,
  type NuagridRootProps,
  type ReactGridRuntime,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      childLevels: ["lines"],
      options: {},
      columns: [
        text({ id: "customer", name: "Customer", isSortable: true }),
        number({ id: "total", name: "Total", width: { minimum: 90, maximum: 90 } }),
      ],
    },
    lines: {
      name: "lines",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "item", name: "Item" }),
        number({ id: "qty", name: "Qty", width: { minimum: 70, maximum: 70 } }),
      ],
    },
  },
};
const order = (rowKey: string) => ({
  rowKey,
  levelName: "orders",
  values: { customer: `Customer ${rowKey}`, total: 10 },
  childLevels: { lines: [{ rowKey: `${rowKey}-1`, levelName: "lines", values: { item: "Bolt", qty: 2 } }] },
});

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

const createRuntime = (schema: GridSchema) =>
  createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource([order("1"), order("2")]),
    areDetailsExpandedByDefault: true,
  });

beforeEach(() => {
  runtime = createRuntime(schema);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const mount = (props: NuagridRootProps = {}) =>
  act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot {...props} />
      </GridRuntimeProvider>,
    ),
  );

/** The tracks of each open level named `levelName`. */
const tracksOf = (levelName: string) =>
  [...container.querySelectorAll<HTMLElement>(`[data-grid-level="${levelName}"]`)].map((level) =>
    level.style.getPropertyValue("--nua-grid-template-columns"),
  );

/** The edge of the first header of the column, which is `width` px wide on the screen. */
function edgeOf(colId: string, width: number): HTMLElement {
  const header = container.querySelector<HTMLElement>(`[data-grid-part="header-cell"][data-col-id="${colId}"]`)!;
  header.getBoundingClientRect = () => ({ width }) as DOMRect;
  const edge = header.querySelector<HTMLElement>('[data-grid-part="column-resize-handle"]')!;
  edge.setPointerCapture = () => {};
  return edge;
}

const send = (edge: HTMLElement, type: string, clientX: number) =>
  act(async () => {
    const init = { bubbles: true, cancelable: true, button: 0, detail: 1, clientX };
    edge.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init));
  });

/** A drag as the browser sends it. */
async function drag(edge: HTMLElement, from: number, ...to: readonly number[]) {
  await send(edge, "pointerdown", from);
  await send(edge, "mousedown", from);
  for (const clientX of to) await send(edge, "pointermove", clientX);
  const end = to.at(-1) ?? from;
  for (const type of ["pointerup", "mouseup", "click"]) await send(edge, type, end);
}

describe("dragging the edge of a column", () => {
  it("widens the column in every open level of the name while the pointer moves, and tells the host once", async () => {
    const onColumnWidthsChange = vi.fn();
    await mount({ onColumnWidthsChange });
    const edge = edgeOf("item", 200);

    await send(edge, "pointerdown", 100);
    await send(edge, "pointermove", 130);
    expect(tracksOf("lines")).toEqual(["230px 70px", "230px 70px"]);
    await send(edge, "pointermove", 160);
    expect(tracksOf("lines")).toEqual(["260px 70px", "260px 70px"]);
    expect(onColumnWidthsChange).not.toHaveBeenCalled();

    await send(edge, "pointerup", 160);
    expect(onColumnWidthsChange.mock.calls).toEqual([["lines", { item: 260 }]]);
    expect(tracksOf("orders")).toEqual(["minmax(120px, 1fr) 90px"]);

    await send(edge, "pointermove", 300);
    expect(tracksOf("lines")[0]).toBe("260px 70px");
  });

  it("does not render the open levels of other names, because there can be hundreds", async () => {
    // Each lines level calls this every time it renders, so the calls count the renders.
    const renderLabelLink = vi.fn(() => null);
    runtime.dispose();
    runtime = createRuntime({
      ...schema,
      levels: { ...schema.levels, lines: { ...schema.levels.lines, renderLabelLink } },
    });
    await mount();
    renderLabelLink.mockClear();

    await drag(edgeOf("total", 90), 500, 520, 540);
    expect(tracksOf("orders")).toEqual(["minmax(120px, 1fr) 130px"]);
    expect(renderLabelLink).not.toHaveBeenCalled();

    await drag(edgeOf("qty", 70), 500, 520);
    expect(tracksOf("lines")).toEqual(["minmax(120px, 1fr) 90px", "minmax(120px, 1fr) 90px"]);
    expect(renderLabelLink).toHaveBeenCalled();
  });

  it("starts from the widths that the host saved, and tells it of these too", async () => {
    const onColumnWidthsChange = vi.fn();
    await mount({ initialColumnWidths: { orders: { total: 140 } }, onColumnWidthsChange });
    expect(tracksOf("orders")).toEqual(["minmax(120px, 1fr) 140px"]);

    await drag(edgeOf("customer", 300), 300, 250);
    expect(onColumnWidthsChange.mock.calls).toEqual([["orders", { customer: 250, total: 140 }]]);
  });

  it("goes past the limits of the column's schema, and stops at 48 px", async () => {
    await mount();
    await drag(edgeOf("total", 90), 500, 900);
    expect(tracksOf("orders")).toEqual(["minmax(120px, 1fr) 490px"]);
    await drag(edgeOf("total", 490), 900, 10);
    expect(tracksOf("orders")).toEqual(["minmax(120px, 1fr) 48px"]);
  });

  it("does not sort by the column, and a press without a move changes nothing", async () => {
    const onColumnWidthsChange = vi.fn();
    await mount({ onColumnWidthsChange });
    await drag(edgeOf("customer", 300), 300, 340);
    expect(runtime.read(topics.level(createRootPath("orders")))?.query.sort ?? []).toEqual([]);

    await drag(edgeOf("total", 90), 500);
    expect(onColumnWidthsChange).toHaveBeenCalledTimes(1);
    expect(tracksOf("orders")).toEqual(["340px 90px"]);
  });
});
