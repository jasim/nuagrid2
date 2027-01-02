// @vitest-environment happy-dom
// Which cells hold their text themselves and which have an element inside,
// through the real grid. How they look is for a browser to say.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  boolean,
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  currency,
  date,
  foreignKey,
  GridRuntimeProvider,
  identifier,
  lookupValue,
  NuagridRoot,
  number,
  parseTimeZone,
  percentage,
  select,
  setDisplayTimeZone,
  text,
  timestamp,
  addExpansionControl,
  type ColumnSchema,
  type CommitResult,
  type DataSource,
  type GridSchema,
  type LevelSchema,
  type LookupSource,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

setDisplayTimeZone(parseTimeZone("UTC")!);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const level = (name: string, columns: ColumnSchema[], rest: Partial<LevelSchema> = {}): LevelSchema => ({
  name,
  columns,
  childLevels: [],
  options: {},
  ...rest,
});

function mountGrid(schema: GridSchema, rows: RowNode[], commit?: DataSource["commit"]) {
  const runtime = createGridRuntime({
    schema,
    dataSource: { ...createInMemoryDataSource(rows), ...(commit && { commit }) },
    areDetailsExpandedByDefault: true,
  });
  act(() =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>,
    ),
  );
  return runtime;
}

/** Draws one row with one cell, holding `value`, and returns the cell. */
function mountCell(column: ColumnSchema, value: unknown): HTMLElement {
  mountGrid({ rootLevelName: "orders", levels: { orders: level("orders", [column]) } }, [
    { rowKey: "1", levelName: "orders", values: { [column.id]: value } },
  ]);
  return cell(column.id);
}

const cell = (colId: string) =>
  container.querySelector<HTMLElement>(`[data-grid-part="cell"][data-col-id="${colId}"]`)!;
const contentBox = (of: Element) => of.querySelector('[data-grid-part="cell-content"]');

const amsterdam = { value: "ams", label: "Amsterdam" };
const cities: LookupSource = {
  valueLookup: {
    getEntryForValue: (value) => (value === "ams" ? amsterdam : undefined),
    loadMissingEntries: async () => {},
    subscribeEntriesChanged: () => () => {},
  },
};
const named = { id: "it", name: "It" };

describe("a cell that shows only text", () => {
  it.each<[string, ColumnSchema, unknown, string]>([
    ["text", text(named), "Acme Ltd", "Acme Ltd"],
    ["an identifier", identifier(named), "SO-1", "SO-1"],
    ["a number", number(named), 1234, "1,234"],
    ["a currency", currency(named), 5, "5.00"],
    ["a percentage", percentage(named), 0.4, "40%"],
    ["a dot for zero, where the column asks for it", currency({ ...named, zeroDisplay: "dot" }), 0, "·"],
    ["nothing for zero, where the column asks for it", percentage({ ...named, zeroDisplay: "blank" }), 0, ""],
    ["an amount in a column that shows zero as a dot", number({ ...named, zeroDisplay: "dot" }), 7, "7"],
    ["a date", date(named), "2026-12-09", "2026-12-09"],
    ["a select's label", select({ ...named, options: [{ value: 1, label: "Open" }] }), 1, "Open"],
    ["a value a boolean column cannot read", boolean(named), "maybe", "maybe"],
    ["no value", select({ ...named, options: ["Open"] }), null, ""],
    ["a string a host returns", text({ ...named, renderCell: () => "Dec 9" }), 1, "Dec 9"],
    ["a number a host returns", text({ ...named, renderCell: () => 0 }), 1, "0"],
    [
      "the default content, returned as it is",
      date({ ...named, renderCell: (props) => props.defaultContent }),
      "2026-12-09",
      "2026-12-09",
    ],
  ])("holds %s itself, with no element inside", (_what, column, value, shown) => {
    const mountedCell = mountCell(column, value);
    expect(mountedCell.childElementCount).toBe(0);
    expect(mountedCell.textContent).toBe(shown);
  });

  it("is marked with what its look comes from: whether a number is negative, and the side its column is aligned to", () => {
    const mountedCell = mountCell(number({ ...named, colorRule: "signed" }), -5);
    expect(mountedCell.dataset).toMatchObject({ font: "number", tone: "negative", align: "right" });
    act(() => root.render(null));
    expect(mountCell(number({ ...named, align: "center" }), 5).dataset.align).toBe("center");
  });
});

describe("a cell with more than text", () => {
  it.each<[string, ColumnSchema, unknown, string]>([
    ["an element a host returns", text({ ...named, renderCell: () => <a href="#x">Open</a> }), 1, "a"],
    [
      "an element a host draws a lookup entry with",
      lookupValue({ ...named, ...cities, renderEntry: ({ entry }) => <b>{entry.label}</b> }),
      "ams",
      "b",
    ],
    ["an expand control", addExpansionControl(identifier(named)), "SO-1", '[data-grid-part="expand-cell"]'],
    ["a lookup's label, which may come later", foreignKey({ ...named, ...cities }), "ams", '[data-tone="link"]'],
    ["a checkmark", boolean(named), true, "svg"],
    ["text of several lines", text({ ...named, display: "multiLine" }), "One\nTwo", "span"],
    ["a timestamp, which has a tooltip", timestamp(named), "2026-12-01T10:30:45Z", "span"],
  ])("keeps %s in a box inside it", (_what, column, value, selector) => {
    expect(contentBox(mountCell(column, value))!.querySelector(selector)).not.toBeNull();
  });

  it("draws the default content in the element a host wraps it in, with the same look", () => {
    const column = number({
      ...named,
      colorRule: "negative",
      renderCell: ({ defaultContent }) => <em>{defaultContent}</em>,
    });
    const wrapped = mountCell(column, 5).querySelector("em")!;
    expect(wrapped.textContent).toBe("5");
    expect(wrapped.querySelector<HTMLElement>('[data-grid-part="text-cell"]')!.dataset).toMatchObject({
      font: "number",
      tone: "negative",
    });
  });
});

it("a cell holds its new text itself while that is saved and when it was refused", async () => {
  let answer: (result: CommitResult) => void;
  const runtime = mountGrid(
    { rootLevelName: "orders", levels: { orders: level("orders", [text(named)]) } },
    [{ rowKey: "1", levelName: "orders", values: { it: "Acme" } }],
    () => new Promise((resolve) => (answer = (result) => resolve([result]))),
  );
  const cellContents = () => [cell("it").dataset.cellStatus, cell("it").childElementCount, cell("it").textContent];

  act(() => void runtime.writeCells(createRootPath("orders"), [{ rowKey: "1", colId: "it", value: "Contoso" }]));
  expect(cellContents()).toEqual(["saving", 0, "Contoso"]);
  await act(async () => answer({ kind: "refused", reason: "Locked" }));
  expect(cellContents()).toEqual(["refused", 0, "Contoso"]);
  expect(cell("it").title).toBe("Not saved: Locked");
});

describe("a cell whose text the browser translated, which puts another node in place of it", () => {
  const translate = (mountedCell: HTMLElement) => {
    const translated = document.createElement("font");
    translated.textContent = mountedCell.textContent;
    mountedCell.firstChild!.replaceWith(translated);
  };

  it("shows a value written to it", () => {
    const runtime = mountGrid(
      { rootLevelName: "orders", levels: { orders: level("orders", [text(named)]) } },
      [{ rowKey: "1", levelName: "orders", values: { it: "Acme" } }],
      () => new Promise(() => {}),
    );
    translate(cell("it"));
    act(() => void runtime.writeCells(createRootPath("orders"), [{ rowKey: "1", colId: "it", value: "Contoso" }]));
    expect(cell("it").textContent).toBe("Contoso");
  });

  it("opens its editor", () => {
    const mountedCell = mountCell(text({ ...named, edit: "default" }), "Acme");
    translate(mountedCell);
    for (const detail of [1, 2]) {
      act(
        () => void mountedCell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail })),
      );
    }
    expect(contentBox(mountedCell)!.textContent).toBe("Acme");
    expect(mountedCell.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!.value).toBe("Acme");
  });
});

it("a cell has its text in a box beside the editor while it is edited, and holds it itself again afterwards", () => {
  const mountedCell = mountCell(text({ ...named, edit: "default" }), "Acme");
  const press = (detail: number) =>
    act(() => mountedCell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail })));
  press(1);
  press(2);
  expect(contentBox(mountedCell)!.textContent).toBe("Acme");
  expect(contentBox(mountedCell)!.querySelector("input")).toBeNull();
  expect(mountedCell.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!.value).toBe("Acme");

  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(cell("it")).toBe(mountedCell);
  expect(mountedCell.childElementCount).toBe(0);
  expect(mountedCell.textContent).toBe("Acme");
  expect(document.activeElement).toBe(mountedCell);
});

describe("verticalAlign", () => {
  const rows: RowNode[] = [
    {
      rowKey: "1",
      levelName: "orders",
      values: { order: "SO-1", total: 5 },
      childLevels: { lines: [{ rowKey: "a", levelName: "lines", values: { item: "Tea", qty: 2 } }] },
    },
  ];
  /** Which of the four columns keep their content at the top, given what each place says. */
  const columnsAtTop = (of: Record<"grid" | "orders" | "total" | "lines" | "qty", "top" | "center" | undefined>) => {
    mountGrid(
      {
        rootLevelName: "orders",
        verticalAlign: of.grid,
        levels: {
          orders: level(
            "orders",
            [text({ id: "order", name: "Order" }), number({ id: "total", name: "Total", verticalAlign: of.total })],
            {
              childLevels: ["lines"],
              verticalAlign: of.orders,
            },
          ),
          lines: level(
            "lines",
            [text({ id: "item", name: "Item" }), number({ id: "qty", name: "Qty", verticalAlign: of.qty })],
            {
              verticalAlign: of.lines,
            },
          ),
        },
      },
      rows,
    );
    return ["order", "total", "item", "qty"].filter((colId) => cell(colId).dataset.verticalAlign === "top");
  };
  const unset = { grid: undefined, orders: undefined, total: undefined, lines: undefined, qty: undefined };

  it.each([
    ["is center where nothing is said", unset, []],
    ["is the grid's for every level", { ...unset, grid: "top" }, ["order", "total", "item", "qty"]],
    [
      "is the level's for its own columns, and not for the level under its rows",
      { ...unset, orders: "top" },
      ["order", "total"],
    ],
    ["is the level's before the grid's", { ...unset, grid: "top", lines: "center" }, ["order", "total"]],
    [
      "is the column's before its level's and the grid's",
      { ...unset, grid: "top", orders: "center", total: "top", qty: "center" },
      ["total", "item"],
    ],
  ] as const)("%s", (_rule, settings, atTop) => {
    expect(columnsAtTop(settings)).toEqual(atTop);
  });

  it("top gives a cell that shows only text a box, which holds the text itself", () => {
    const mountedCell = mountCell(text({ ...named, verticalAlign: "top" }), "Acme");
    expect(mountedCell.querySelectorAll("*")).toHaveLength(1);
    expect(contentBox(mountedCell)!.textContent).toBe("Acme");
  });
});
