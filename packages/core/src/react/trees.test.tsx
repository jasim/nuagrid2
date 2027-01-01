// @vitest-environment happy-dom
// Rows under rows as a user sees them, through the real grid, over flat rows in memory that a host lays out.
import { act, cloneElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridRuntimeProvider,
  layOutByParentKey,
  NuagridRoot,
  number,
  text,
  addExpansionControl,
  type GridSchema,
  type InMemoryDataSource,
  type ReactGridRuntime,
  type RowNode,
} from "./index";
import { RowId } from "../core/shared";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "accounts",
  levels: {
    accounts: {
      name: "accounts",
      rowHeaderColumn: "none",
      childLevels: ["entries"],
      options: { canCreateDrafts: true },
      columns: [
        addExpansionControl(text({ id: "name", name: "Account", edit: "default" })),
        text({ id: "parent_id", name: "Under", edit: "default" }),
        number({ id: "balance", name: "Balance" }),
      ],
    },
    entries: {
      name: "entries",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [text({ id: "memo", name: "Memo" })],
    },
  },
};
const accountsPath = createRootPath("accounts");
const account = (rowKey: string, name: string, parent_id: string | null): RowNode => ({
  rowKey,
  levelName: "accounts",
  values: { name, parent_id, balance: 0 },
  childLevels: { entries: [{ rowKey: "e", levelName: "entries", values: { memo: `Opening ${name}` } }] },
});
const accounts = [
  account("assets", "Assets", null),
  account("income", "Income", null),
  account("cash", "Cash", "assets"),
  account("petty", "Petty cash", "cash"),
  account("sales", "Sales", "income"),
];

let container: HTMLDivElement;
let root: Root;
let flat: InMemoryDataSource;
let runtime: ReactGridRuntime;

const grid = () => (
  <GridRuntimeProvider runtime={runtime}>
    <NuagridRoot />
  </GridRuntimeProvider>
);

beforeEach(() => {
  flat = createInMemoryDataSource(accounts);
  runtime = createGridRuntime({
    schema,
    dataSource: {
      ...flat,
      fetch: (request) => ({ nodes: layOutByParentKey(flat.fetch(request).nodes, "parent_id") }),
    },
    areDetailsExpandedByDefault: false,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(grid()));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

/** The rows of the accounts, without those of the entries under them. */
const rows = () =>
  [...container.querySelectorAll<HTMLElement>('[data-grid-part="row"]')].filter((row) => cellOf(row, "name") !== null);
const cellOf = (row: HTMLElement, colId: string) => row.querySelector<HTMLElement>(`[data-col-id="${colId}"]`)!;
const rowOf = (name: string) => rows().find((row) => cellOf(row, "name").textContent === name)!;
const chevronOf = (name: string) => rowOf(name).querySelector<HTMLButtonElement>('[data-grid-part="expand-chevron"]');
/** The accounts from the top down without the blank row, each with a dot for each step that it is drawn further in. */
const outline = () =>
  rows()
    .slice(0, -1)
    .map((row) => {
      const indent = row.querySelector<HTMLElement>('[data-grid-part="expand-cell"]')!.style;
      return "·".repeat(Number(indent.getPropertyValue("--nua-grid-tree-depth"))) + cellOf(row, "name").textContent;
    });
const pressOn = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })));
const pressKey = (key: string) =>
  act(() =>
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );

/** The open editor's text becoming `value`, as the browser says it after typing. */
const type = (value: string) =>
  act(() => {
    const input = document.activeElement as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
/** The user gives the account `name` the parent `parentKey`, and Enter saves it. */
async function moveUnder(name: string, parentKey: string) {
  pressOn(cellOf(rowOf(name), "parent_id"));
  pressKey("Enter");
  type(parentKey);
  pressKey("Enter");
  await act(() => runtime.whenIdle());
}

const ALL = ["Assets", "·Cash", "··Petty cash", "Income", "·Sales"];

describe("a tree on screen", () => {
  it("draws each account as far in as it stands, and says so to a screen reader", () => {
    expect(outline()).toEqual(ALL);
    expect(rows().map((row) => row.getAttribute("aria-level"))).toEqual(["1", "2", "3", "1", "2", "1"]);
    expect(container.querySelector("[data-testid=grid]")!.getAttribute("role")).toBe("treegrid");
  });

  it("says of each row, to a screen reader, where it stands among the rows beside it and whether it is expanded", () => {
    const said = () =>
      rows().map((row) => {
        const place = `${row.getAttribute("aria-posinset")} of ${row.getAttribute("aria-setsize")}`;
        return [cellOf(row, "name").textContent, place, row.getAttribute("aria-expanded")];
      });
    // A leaf has the entries under it to open. The blank row counts as one of the rows at the top.
    expect(said()).toEqual([
      ["Assets", "1 of 3", "true"],
      ["Cash", "1 of 1", "true"],
      ["Petty cash", "1 of 1", "false"],
      ["Income", "2 of 3", "true"],
      ["Sales", "1 of 1", "false"],
      ["", "3 of 3", null],
    ]);
    pressOn(chevronOf("Assets")!);
    expect(said()[0]).toEqual(["Assets", "1 of 3", "false"]);
    pressOn(chevronOf("Sales")!);
    expect(rowOf("Sales").getAttribute("aria-expanded")).toBe("true");
  });

  it("is collapsed and expanded by the control, and the same by Space on its cell", () => {
    expect(chevronOf("Assets")!.getAttribute("aria-expanded")).toBe("true");
    pressOn(chevronOf("Assets")!);
    expect(outline()).toEqual(["Assets", "Income", "·Sales"]);
    expect(chevronOf("Assets")!.getAttribute("aria-expanded")).toBe("false");
    pressOn(chevronOf("Assets")!);
    expect(outline()).toEqual(ALL);

    pressOn(cellOf(rowOf("Assets"), "name"));
    pressKey(" ");
    expect(outline()).toEqual(["Assets", "Income", "·Sales"]);
    pressKey(" ");
    expect(outline()).toEqual(ALL);
  });

  it("gives the control to the rows under an account that has any, and to its detail level otherwise", () => {
    pressOn(chevronOf("Cash")!);
    expect(container.textContent).not.toContain("Opening");
    pressOn(chevronOf("Sales")!);
    expect(container.textContent).toContain("Opening Sales");
    expect(outline().slice(0, 4)).toEqual(["Assets", "·Cash", "Income", "·Sales"]);
  });

  it("puts focus, with the cursor, on the account that hides the cursor's when it is collapsed by the mouse", () => {
    pressOn(cellOf(rowOf("Petty cash"), "balance"));
    pressOn(chevronOf("Assets")!);
    expect(document.activeElement).toBe(cellOf(rowOf("Assets"), "balance"));
  });

  it("draws an account that was given another parent under that one, with the accounts under it", async () => {
    await moveUnder("Cash", "sales");
    expect(outline()).toEqual(["Assets", "Income", "·Sales", "··Cash", "···Petty cash"]);
    // Nothing is under Assets now, so its control is for its entries, and Sales has accounts under it.
    pressOn(chevronOf("Sales")!);
    expect(outline()).toEqual(["Assets", "Income", "·Sales"]);
    pressOn(chevronOf("Assets")!);
    expect(container.textContent).toContain("Opening Assets");
  });

  it("says that accounts are under one another in a loop, and keeps the rows it had until one is given another parent", async () => {
    await moveUnder("Assets", "petty");
    expect(container.querySelector('[role="alert"]')!.textContent).toMatch(/loop, by "parent_id" \(rowKey "/);
    expect(outline()).toEqual(ALL);
    await moveUnder("Assets", "income");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(outline()).toEqual(["Income", "·Assets", "··Cash", "···Petty cash", "·Sales"]);
  });

  it("leaves the accounts that were under a removed one, which the host then puts at the top", async () => {
    await act(async () => void (await runtime.removeRows(accountsPath, ["cash"])));
    expect(outline()).toEqual(["Assets", "Income", "·Sales", "Petty cash"]);
  });
});

describe("a new account", () => {
  it.each([
    ["is", <StrictMode />],
    ["is not", <></>],
  ])("takes the name typed after a host adds it and opens its editor in one go, where React %s strict", (_, mode) => {
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(cloneElement(mode, {}, grid())));
    act(() => {
      const added = runtime.addDraft(accountsPath, { parent_id: "assets" });
      if (!added.ok) throw new Error(`refused: ${added.refusal.why}`);
      runtime.dispatch({ do: "openEdit", at: { rowId: added.rowId!, colId: "name" }, start: { kind: "enter" } });
    });
    type("Bank");
    pressKey("Enter");
    expect(outline()).toContain("·Bank");
  });

  it("is drawn below the level's rows until it is saved, and then under the parent that the host gave as a value", async () => {
    const newRowIds: RowId[] = [];
    act(() => {
      const added = runtime.addDraft(accountsPath, { name: "Bank", parent_id: "assets" });
      if (added.ok) newRowIds.push(added.rowId!);
    });
    expect(outline()).toEqual([...ALL, "Bank"]);
    await act(async () => void (await runtime.submitDraft(accountsPath, RowId.rowKey(newRowIds[0]))));
    expect(outline()).toEqual(["Assets", "·Cash", "··Petty cash", "·Bank", "Income", "·Sales"]);
  });
});
