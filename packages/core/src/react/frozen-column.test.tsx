// @vitest-environment happy-dom
// The column that stays in view while the others scroll sideways, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  identifier,
  NuagridRoot,
  number,
  text,
  type GridSchema,
  type NuagridRootProps,
  type ReactGridRuntime,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const level = { rowHeaderColumn: "none", options: {} } as const;
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      ...level,
      name: "orders",
      childLevels: ["lines"],
      columns: [
        identifier({ id: "id", name: "ID" }),
        { ...text({ id: "customer", name: "Customer" }), cardPlace: "title" },
        number({ id: "total", name: "Total" }),
      ],
    },
    lines: {
      ...level,
      name: "lines",
      childLevels: [],
      columns: [
        number({ id: "line", name: "Line" }),
        { ...text({ id: "product", name: "Product" }), cardPlace: "title" },
      ],
    },
  },
};

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(() => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource([
      {
        rowKey: "1",
        levelName: "orders",
        values: { id: 1, customer: "Asha Traders", total: 120 },
        childLevels: { lines: [{ rowKey: "a", levelName: "lines", values: { line: 1, product: "Lamp" } }] },
      },
    ]),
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

async function draw(props: NuagridRootProps): Promise<void> {
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot {...props} />
      </GridRuntimeProvider>,
    ),
  );
}

/** What stays in view: the part of the grid and its column, in the order of the page. */
const frozenCells = () =>
  [...container.querySelectorAll<HTMLElement>('[data-frozen="true"]')].map(
    ({ dataset }) => `${dataset.gridPart} ${dataset.colId}`,
  );

it("keeps the column that names the row in view, in each level its own, with its header", async () => {
  await draw({});
  expect(frozenCells()).toEqual(["header-cell customer", "cell customer", "header-cell product", "cell product"]);
});

it("lets a column scroll away that a person made so wide that it could hide all others", async () => {
  await draw({ initialColumnWidths: { orders: { customer: 900 }, lines: { product: 300 } } });
  expect(frozenCells()).toEqual(["header-cell product", "cell product"]);
});
