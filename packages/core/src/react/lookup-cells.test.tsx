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
  type LookupEntry,
  type LookupSource,
  type ReactGridRuntime,
  type RowNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The accounts on the server. */
let accounts: Map<unknown, string>;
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
      search: ({ searchText = "" } = {}) =>
        askServer(`search ${searchText}`, () => ({
          entries: [...accounts]
            .filter(([, label]) => label.toLowerCase().includes(searchText))
            .map(([value, label]) => ({ value: value as number, label })),
        })),
    },
  };
}

beforeEach(async () => {
  accounts = new Map([
    [1, "Rent"],
    [2, "Groceries"],
    [3, "Gross pay"],
  ]);
  unanswered = new Map();
  requests = [];
  const schema: GridSchema = {
    rootLevelName: "drafts",
    levels: {
      drafts: {
        name: "drafts",
        childLevels: [],
        options: {},
        columns: [foreignKey({ id: "account", name: "Account", edit: "default", ...createAccountLookup() })],
      },
    },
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
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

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
/** Opens the editor with a press on the cell and Enter. */
async function openEditor(index: number): Promise<void> {
  act(() => void cells()[index].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })));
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
  await act(async () => unanswered.get("search rent")!.fail());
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
