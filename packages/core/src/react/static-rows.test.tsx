// @vitest-environment happy-dom
// Rows that the user only looks at, a banner and a blank line, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  text,
  type GridSchema,
  type InteractionOptions,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "name", name: "Account", edit: "default" }),
        number({ id: "amount", name: "Amount", edit: "default" }),
        { id: "print", name: "", renderCell: () => <button type="button">Print</button> },
      ],
    },
  },
};
const row = (rowKey: string, kind: RowNode["kind"], values: RowNode["values"]): RowNode => ({
  rowKey,
  levelName: "accounts",
  kind,
  values,
});
const ROWS = [
  row("banner", "static", { name: "Direct expenses" }),
  row("purchase", "record", { name: "Purchase", amount: 45500 }),
  row("gap", "static", {}),
  row("rent", "record", { name: "Rent", amount: 900 }),
];

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const draw = (interaction: InteractionOptions) => {
  runtime = createGridRuntime({ schema, dataSource: createInMemoryDataSource(ROWS), ...interaction });
  act(() =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>,
    ),
  );
};
const rowOf = (rowKey: string) => container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"]`)!;
const cellOf = (rowKey: string, colId: string) => rowOf(rowKey).querySelector<HTMLElement>(`[data-col-id="${colId}"]`)!;
const textsOf = (rowKey: string) => ["name", "amount", "print"].map((colId) => cellOf(rowKey, colId).textContent);
const pressOn = (element: Element) =>
  act(() => void element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })));
const pressKey = (key: string) =>
  act(
    () =>
      void document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      ),
  );

describe("a static row", () => {
  it("draws the values it has, and nothing in a column where it has none", () => {
    draw({});
    expect(textsOf("banner")).toEqual(["Direct expenses", "", ""]);
    expect(textsOf("gap")).toEqual(["", "", ""]);
    expect(textsOf("rent")).toEqual(["Rent", "900", "Print"]);
  });

  it.each(["cell", "row"] as const)("is passed over by the arrows in a grid whose cursor is on a %s", (at) => {
    draw({ interactionMode: at });
    const placeOf = (rowKey: string) => (at === "cell" ? cellOf(rowKey, "name") : rowOf(rowKey));
    pressOn(cellOf("purchase", "name"));
    expect(document.activeElement).toBe(placeOf("purchase"));
    pressKey("ArrowDown");
    expect(document.activeElement).toBe(placeOf("rent"));
    pressKey("ArrowUp");
    expect(document.activeElement).toBe(placeOf("purchase"));
  });

  it("leaves the cursor where it is when it is pressed, and can take no focus, so that the arrows go on", () => {
    draw({});
    pressOn(cellOf("purchase", "amount"));
    pressOn(cellOf("gap", "amount"));
    expect(cellOf("purchase", "amount").dataset.cursor).toBe("true");
    expect(container.querySelectorAll('[data-row-kind="static"] [tabindex]')).toHaveLength(0);
  });
});
