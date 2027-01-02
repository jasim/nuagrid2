// @vitest-environment happy-dom
// Cells that hold the id of another row, over a server that answers when the test lets it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  foreignKey,
  GridRuntimeProvider,
  NuagridRoot,
  type GridSchema,
  type LookupColumnOptions,
  type LookupEntry,
  type LookupSource,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The accounts on the server, and those of them that are closed. */
let accounts: Map<unknown, string>;
let closedAccounts: Set<unknown>;
/** What was asked of the server and is not answered yet, by what was asked. */
let unanswered: Map<string, { answer: () => void; fail: () => void }>;
let requests: string[];
/** Tells the lookup's subscribers of an account's new name. */
let rename: (value: number, label: string) => void;
let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

const path = createRootPath("drafts");

function askServer<Answer>(request: string, read: () => Answer): Promise<Answer> {
  requests.push(request);
  return new Promise((resolve, reject) =>
    unanswered.set(request, { answer: () => resolve(read()), fail: () => reject(new Error("offline")) }),
  );
}
const answer = (request: string) => act(async () => unanswered.get(request)!.answer());
const fail = (request: string) => act(async () => unanswered.get(request)!.fail());

/** A lookup as a host writes it: it keeps the entries it has read. */
function createAccountLookup(): LookupSource {
  const entries = new Map<unknown, LookupEntry>();
  const listeners = new Set<() => void>();
  const store = (read: readonly LookupEntry[]) => {
    read.forEach((entry) => entries.set(entry.value, entry));
    listeners.forEach((listener) => listener());
  };
  rename = (value, label) => store([{ value, label }]);
  return {
    valueLookup: {
      getEntryForValue: (value) => entries.get(value),
      async loadMissingEntries(values) {
        const read = () =>
          values.flatMap((value) => {
            const label = accounts.get(value);
            return label === undefined ? [] : [{ value: value as number, label }];
          });
        store(await askServer(`labels ${values.join(" ")}`, read));
      },
      subscribeEntriesChanged(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    searchLookup: {
      search: ({ searchText = "", limit } = {}) =>
        askServer(`search ${searchText}`, () => ({
          entries: [...accounts]
            .filter(([value, label]) => label.toLowerCase().includes(searchText) || searchText === `#${value}`)
            .map(([value, label]) => ({ value: value as number, label, isDisabled: closedAccounts.has(value) }))
            .slice(0, limit),
        })),
    },
  };
}

/** Shows five drafts, with the accounts 1, 2, 1, 9 and none. */
async function mountDrafts(options: Partial<LookupColumnOptions> = {}): Promise<void> {
  const account = foreignKey({ id: "account", name: "Account", edit: "default", ...createAccountLookup(), ...options });
  const schema: GridSchema = {
    rootLevelName: "drafts",
    levels: { drafts: { name: "drafts", childLevels: [], options: {}, columns: [account] } },
  };
  const nodes: RowNode[] = [1, 2, 1, 9, null].map((account, index) => ({
    rowKey: `d${index}`,
    levelName: "drafts",
    values: { account },
  }));
  runtime = createGridRuntime({ schema, dataSource: createInMemoryDataSource(nodes) });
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
function unmountDrafts(): void {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
}

beforeEach(async () => {
  accounts = new Map([
    [1, "Rent"],
    [2, "Groceries"],
    [3, "Gross pay"],
  ]);
  closedAccounts = new Set();
  unanswered = new Map();
  requests = [];
  await mountDrafts();
});
afterEach(unmountDrafts);

const cells = () => [...container.querySelectorAll<HTMLElement>('[data-grid-part="cell"]')];
const texts = () => cells().map((cell) => cell.textContent);
const isFaint = (index: number) => cells()[index].querySelector('[data-tone="placeholder"]') !== null;
const input = () => document.querySelector<HTMLInputElement>('[data-grid-part="editor-input"]')!;
const options = () => [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
const popupText = () => document.querySelector("[data-grid-editor-list]")!.textContent;
/** A key going down on what has focus. Says whether it was kept from the browser. */
const pressKey = async (key: string): Promise<"prevented" | "left to the browser"> => {
  const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => void document.activeElement!.dispatchEvent(down));
  return down.defaultPrevented ? "prevented" : "left to the browser";
};
const type = (searchText: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), searchText);
    input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
/** Lets the combobox highlight the first match. */
const highlighted = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const press = (index: number) =>
  act(() => void cells()[index].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })));
/** Opens the editor with a press on the cell and Enter. */
async function openEditor(index: number): Promise<void> {
  press(index);
  await pressKey("Enter");
}

it("asks once for the labels of the cells drawn together, and shows the ids until they are there", async () => {
  expect(requests).toEqual(["labels 1 2 9"]);
  expect(texts()).toEqual(["1", "2", "1", "9", ""]);
  expect(isFaint(0)).toBe(true);
  await answer("labels 1 2 9");
  // The server knows no account 9.
  expect(texts()).toEqual(["Rent", "Groceries", "Rent", "9", ""]);
  expect(isFaint(0)).toBe(false);
  expect(isFaint(3)).toBe(true);
  expect(requests).toHaveLength(1);
});

it("keeps the ids when the labels do not load, and asks again for a cell that gets such a value", async () => {
  await fail("labels 1 2 9");
  expect(texts()).toEqual(["1", "2", "1", "9", ""]);
  await act(async () => void runtime.writeCells(path, [{ rowKey: "d4", colId: "account", value: 1 }]));
  await answer("labels 1");
  expect(texts()).toEqual(["Rent", "2", "Rent", "9", "Rent"]);
});

it("draws a cell again when the entry it shows gets another label", async () => {
  await answer("labels 1 2 9");
  act(() => rename(1, "Office rent"));
  expect(texts()).toEqual(["Office rent", "Groceries", "Office rent", "9", ""]);
});

it("asks for the label of a value that a cell gets later", async () => {
  await answer("labels 1 2 9");
  await act(async () => void runtime.writeCells(path, [{ rowKey: "d4", colId: "account", value: 3 }]));
  expect(texts()[4]).toBe("3");
  await answer("labels 3");
  expect(texts()[4]).toBe("Gross pay");
});

it("lists the cell's own entry, then what a search finds, and says what became of the search", async () => {
  await answer("labels 1 2 9");
  await openEditor(1);
  expect(input().placeholder).toBe("Groceries");
  expect(options()).toEqual(["Groceries"]);
  await answer("search ");
  expect(options()).toEqual(["Groceries", "Rent", "Gross pay"]);

  await type("gro");
  expect(options()).toEqual([]);
  expect(popupText()).toBe("Searching…");
  await answer("search gro");
  expect(options()).toEqual(["Groceries", "Gross pay"]);

  await type("grox");
  await answer("search grox");
  expect(popupText()).toBe("No results.");

  await type("rent");
  await fail("search rent");
  expect(popupText()).toBe("Search failed.");
});

it("drops the answer for a text the user has typed on from", async () => {
  await openEditor(4);
  await type("g");
  await type("gross");
  await answer("search gross");
  await answer("search g");
  expect(options()).toEqual(["Gross pay"]);
});

it("keeps the edit open on Enter before the answer, and saves the first match after it", async () => {
  await openEditor(4);
  await type("gross");
  await highlighted();
  await pressKey("Enter");
  expect(input()).not.toBeNull();
  await answer("search gross");
  await highlighted();
  await pressKey("Enter");
  expect(input()).toBeNull();
  expect(texts()[4]).toBe("3");
});

it("searches only for the character typed over a cell, and saves the first match by Enter", async () => {
  press(4);
  // The browser types the character into the input, which has focus by then.
  if ((await pressKey("g")) === "left to the browser") await type(input().value + "g");
  expect(document.activeElement).toBe(input());
  expect(input().value).toBe("g");
  expect(requests).toEqual(["labels 1 2 9", "search g"]);
  await answer("search g");
  expect(options()).toEqual(["Groceries", "Gross pay"]);
  await highlighted();
  await pressKey("Enter");
  expect(input()).toBeNull();
  expect(texts()[4]).toBe("2");
});

it("lists what the server finds by something else than the label, up to 50 entries", async () => {
  for (let id = 101; id <= 160; id++) accounts.set(id, `Shop ${id}`);
  await openEditor(4);
  await type("#3");
  await answer("search #3");
  expect(options()).toEqual(["Gross pay"]);
  await type("shop");
  await answer("search shop");
  expect(options()).toHaveLength(50);
});

it("saves nothing by Tab when the last text typed finds nothing", async () => {
  await answer("labels 1 2 9");
  await openEditor(1);
  await type("rent");
  await answer("search rent");
  await highlighted();
  await type("rent x");
  await answer("search rent x");
  await highlighted();
  await pressKey("Tab");
  expect(texts()[1]).toBe("Groceries");
});

it("lists a disabled entry, and saves it neither by Tab nor by a click", async () => {
  closedAccounts.add(3);
  await openEditor(4);
  await type("gross");
  await answer("search gross");
  await highlighted();
  expect(options()).toEqual(["Gross pay"]);
  const option = document.querySelector('[role="option"]')!;
  act(() => void option.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
  expect(input()).not.toBeNull();
  await pressKey("ArrowDown");
  await highlighted();
  await pressKey("Tab");
  expect(texts()[4]).toBe("");
});

it("searches the lookup of the row once for a text, though the host makes a new one each time", async () => {
  unmountDrafts();
  await mountDrafts({
    getLookupForRow: () => {
      const { valueLookup } = createAccountLookup();
      return { valueLookup, searchLookup: { search: () => askServer("search of row", () => ({ entries: [] })) } };
    },
  });
  requests = [];
  await openEditor(4);
  await answer("search of row");
  expect(popupText()).toBe("No results.");
  // Someone else's change to the row draws the open editor again.
  await act(async () => void runtime.writeCells(path, [{ rowKey: "d4", colId: "account", value: 3 }]));
  expect(requests.filter((request) => request === "search of row")).toHaveLength(1);
});

it("opens with no list in a column without a search, and closes by Escape", async () => {
  unmountDrafts();
  await mountDrafts({ searchLookup: undefined });
  await openEditor(0);
  expect(document.activeElement).toBe(input());
  expect(document.querySelector("[data-grid-editor-list]")).toBeNull();
  await pressKey("Escape");
  expect(input()).toBeNull();
});

it("draws an entry as the host does, in the cell and in the list, where it says which one is held", async () => {
  unmountDrafts();
  await mountDrafts({
    renderEntry: ({ entry, surface, isSelected }) => (
      <b>{`${surface}: ${entry.label}${isSelected ? " (held)" : ""}`}</b>
    ),
  });
  await answer("labels 1 2 9");
  expect(texts()[1]).toBe("cell: Groceries");
  await openEditor(1);
  await answer("search ");
  expect(options()).toEqual(["option: Groceries (held)", "option: Rent", "option: Gross pay"]);
});
