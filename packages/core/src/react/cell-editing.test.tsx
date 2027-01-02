// @vitest-environment happy-dom
// Editing a cell as a user does, through the real grid, with each of the
// column preset's editors.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boolean,
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  date,
  editorListAttributes,
  GridRuntimeProvider,
  lookupValue,
  NuagridRoot,
  number,
  percentage,
  select,
  parseTimeZone,
  setDisplayTimeZone,
  text,
  timestamp,
  topics,
  type CellEditorProps,
  type CommitResult,
  type DataSource,
  type GridSchema,
  type InMemoryDataSource,
  type ReactGridRuntime,
  type RowNode,
} from "./index";
import { RowId } from "../core/shared";
import type { LookupSource } from "../lookup";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

setDisplayTimeZone(parseTimeZone("UTC")!);

const cities = [
  { value: "ams", label: "Amsterdam" },
  { value: "ber", label: "Berlin" },
  { value: "cph", label: "Copenhagen" },
];
const citySource: LookupSource = {
  valueLookup: {
    getEntryForValue: (value) => cities.find((city) => city.value === value),
    loadMissingEntries: async () => {},
    subscribeEntriesChanged: () => () => {},
  },
  searchLookup: {
    search: async ({ searchText = "" } = {}) => ({
      entries: cities.filter(({ label }) => label.toLowerCase().includes(searchText.toLowerCase())),
    }),
  },
};

/** An editor a host writes, whose list is drawn on the page and not in the cell. */
function HostEditor({ setValue }: CellEditorProps) {
  return (
    <span>
      <input aria-label="Host editor" onChange={(event) => setValue(event.target.value)} />
    </span>
  );
}

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "customer", name: "Customer", edit: "default" }),
        number({ id: "total", name: "Total", edit: { canEdit: (row) => row.values.code !== "invoiced" } }),
        text({ id: "code", name: "Code", edit: "none" }),
        percentage({ id: "packed", name: "Packed", edit: "default" }),
        date({ id: "shipBy", name: "Ship by", edit: "default" }),
        timestamp({ id: "placed", name: "Placed", edit: "default" }),
        boolean({ id: "paid", name: "Paid", edit: "default" }),
        select({ id: "status", name: "Status", edit: "default", options: ["Open", "Packed", "Shipped"] }),
        lookupValue({
          id: "city",
          name: "City",
          edit: "default",
          ...citySource,
        }),
        text({ id: "note", name: "Note", edit: { editor: HostEditor, startsOn: ["enter"] } }),
        select({ id: "size", name: "Size", edit: "default", options: ["S", "M", "L"] }),
      ],
    },
  },
};

const first = {
  customer: "Northwind",
  total: 529,
  code: "N-1",
  packed: 0.4,
  shipBy: "2026-12-09",
  placed: "2026-12-01T10:30:45Z",
  paid: false,
  status: null,
  city: null,
  note: "",
  size: "M",
};
const orders: RowNode[] = [
  { rowKey: "1", levelName: "orders", values: first },
  { rowKey: "2", levelName: "orders", values: { ...first, customer: "Contoso", status: "Packed", city: "ber" } },
];

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;
let source: InMemoryDataSource;
let commit: ReturnType<typeof vi.fn<NonNullable<DataSource["commit"]>>>;
let answers: CommitResult["kind"];
const interceptKey = vi.fn();

beforeEach(() => {
  answers = "saved";
  interceptKey.mockClear();
  source = createInMemoryDataSource(orders);
  commit = vi.fn<NonNullable<DataSource["commit"]>>((path, operations) =>
    answers === "saved"
      ? source.commit!(path, operations)
      : Promise.resolve(operations.map(() => ({ kind: "refused", reason: "not today" }) as const)),
  );
  runtime = createGridRuntime({ schema, dataSource: { ...source, commit } }) as unknown as ReactGridRuntime;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <>
        <button type="button">Save</button>
        <GridRuntimeProvider runtime={runtime}>
          <NuagridRoot interceptKey={interceptKey} />
        </GridRuntimeProvider>
        <ul {...editorListAttributes()}>
          <li tabIndex={-1}>From the host editor's list</li>
        </ul>
      </>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
});

const cell = (colId: string, rowKey = "1") =>
  document.querySelector<HTMLElement>(`[data-row-key="${rowKey}"] [data-grid-part="cell"][data-col-id="${colId}"]`)!;
const saveButton = () => container.querySelector<HTMLElement>("button")!;
const input = () => document.querySelector<HTMLInputElement>('[data-grid-part="editor-overlay"] input')!;
const editedCell = () => document.querySelector<HTMLElement>('[data-editing="true"]');
const cellValueOf = (colId: string, rowKey = "1") =>
  runtime.read(topics.cell(RowId.createForEntity(createRootPath("orders"), rowKey), colId))?.value;
const cursorColumn = () => {
  const cursor = runtime.read(topics.cursor());
  return cursor.at === "cell" ? `${RowId.rowKey(cursor.rowId)} ${cursor.colId}` : cursor.at;
};
/** The primary button going down on `element`, for the `clickCount`th time in a row. Says whether the browser may move focus there. */
const pressOn = (element: Element, clickCount = 1): "prevented" | "left to the browser" => {
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: clickCount });
  act(() => element.dispatchEvent(press));
  return press.defaultPrevented ? "prevented" : "left to the browser";
};
/** A key going down, and up, on what has focus. Says whether it was kept from the browser. */
const pressKey = (key: string, modifiers: KeyboardEventInit = {}): "prevented" | "left to the browser" => {
  const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  act(() => document.activeElement!.dispatchEvent(down));
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...modifiers })));
  return down.defaultPrevented ? "prevented" : "left to the browser";
};
/** The input's text becoming `value`, as the browser says it after typing. */
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
/** A letter pressed on a cell. The browser types it into the editor's input when the grid leaves the key to it. */
const typeOver = (element: Element, letter: string) => {
  pressOn(element);
  if (pressKey(letter) === "left to the browser") type(input().value + letter);
};
/** Lets the combobox draw its list and its highlight. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const options = () => [...document.querySelectorAll('[role="option"]')];
const openByEnter = (colId: string, rowKey = "1") => {
  pressOn(cell(colId, rowKey));
  pressKey("Enter");
};

describe("a cell's editor", () => {
  it.each([
    ["Enter", () => pressKey("Enter"), "Northwind"],
    ["a double press", () => pressOn(cell("customer"), 2), "Northwind"],
    ["a typed character, which it starts with", () => pressKey("x"), "x"],
  ])("opens over the cell by %s, and has focus", (_how, open, shown) => {
    pressOn(cell("customer"));
    expect(editedCell()).toBeNull();
    expect(open()).toBe("prevented");
    expect(editedCell()).toBe(cell("customer"));
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe(shown);
    expect(cell("customer").textContent).toContain("Northwind");
  });

  it("does not open on a cell that cannot be edited, which says so", () => {
    expect(cell("code").getAttribute("aria-readonly")).toBe("true");
    expect(cell("customer").hasAttribute("aria-readonly")).toBe(false);
    expect(cell("customer").getAttribute("data-editable")).toBe("true");
    pressOn(cell("code"), 2);
    pressKey("x");
    expect(editedCell()).toBeNull();
    expect(document.activeElement).toBe(cell("code"));
  });

  it("does not open on a cell that its column locks on the row, once the row says so, and does on the row below", () => {
    expect(cell("total").getAttribute("data-editable")).toBe("true");
    const cells = [{ rowKey: "1", colId: "code", value: "invoiced" }];
    act(() => void runtime.dispatch({ do: "writeCells", path: createRootPath("orders"), cells }));

    expect(cell("total").getAttribute("aria-readonly")).toBe("true");
    pressOn(cell("total"), 2);
    pressKey("5");
    expect(editedCell()).toBeNull();
    openByEnter("total", "2");
    expect(editedCell()).toBe(cell("total", "2"));
  });

  it("saves by Enter and goes down, and writes nothing by Escape, with focus back on the cell", () => {
    openByEnter("customer");
    type("Fabrikam");
    expect(pressKey("Escape")).toBe("prevented");
    expect(editedCell()).toBeNull();
    expect(document.activeElement).toBe(cell("customer"));
    expect(cellValueOf("customer")).toBe("Northwind");

    pressKey("Enter");
    type("Fabrikam");
    pressKey("Enter");
    expect(cellValueOf("customer")).toBe("Fabrikam");
    expect(cursorColumn()).toBe("2 customer");
    expect(document.activeElement).toBe(cell("customer", "2"));
    expect(editedCell()).toBeNull();
  });

  it("leaves Escape and Enter to the input method while text is being composed", () => {
    openByEnter("customer");
    type("Fabrikam");
    for (const key of ["Escape", "Enter"]) {
      expect(pressKey(key, { isComposing: true })).toBe("left to the browser");
      expect(editedCell()).toBe(cell("customer"));
      expect(input().value).toBe("Fabrikam");
    }
    pressKey("Enter");
    expect(cellValueOf("customer")).toBe("Fabrikam");
  });

  it("goes from cell to cell by Tab, stopping without an editor on one that cannot be edited and on a checkbox", () => {
    openByEnter("customer");
    type("Fabrikam");
    expect(pressKey("Tab")).toBe("prevented");
    expect(cellValueOf("customer")).toBe("Fabrikam");
    expect(editedCell()).toBe(cell("total"));
    expect(document.activeElement).toBe(input());
    pressKey("Tab");
    expect(document.activeElement).toBe(cell("code"));
    expect(editedCell()).toBeNull();

    openByEnter("placed");
    pressKey("Tab");
    expect(document.activeElement).toBe(cell("paid"));
    expect(cellValueOf("paid")).toBe(false);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("has every key to itself: the host's interceptKey is asked about none pressed in it", () => {
    openByEnter("customer");
    expect(interceptKey).toHaveBeenCalledTimes(1);
    for (const key of ["x", "ArrowLeft", "Tab"]) pressKey(key);
    expect(interceptKey).toHaveBeenCalledTimes(1);
  });

  it("keeps its focus and its text when a refetch leaves its row out, which is marked and goes when the cursor leaves it", async () => {
    openByEnter("customer");
    type("Fab");
    const editor = input();
    act(() => source.replaceRows([orders[1]]));
    await act(() => runtime.whenIdle());
    expect(document.activeElement).toBe(editor);
    const row = cell("customer").closest<HTMLElement>('[role="row"]')!;
    expect([row.dataset.listedForCursor, row.title]).toEqual([
      "true",
      "No longer in this list. The row goes when you leave it.",
    ]);

    type("Fabrikam");
    pressKey("Enter");
    expect(commit).toHaveBeenCalledExactlyOnceWith(createRootPath("orders"), [
      expect.objectContaining({ kind: "set", rowKey: "1", colId: "customer", value: "Fabrikam" }),
    ]);
    expect(cell("customer")).toBeNull();
    expect(document.activeElement).toBe(cell("customer", "2"));
    expect(cell("customer", "2").textContent).toContain("Contoso");
  });

  it("opens by a double press on the row pressed first, also when that press took out the row above and moved it", async () => {
    openByEnter("customer");
    const third = { ...orders[1], rowKey: "3" };
    act(() => source.replaceRows([orders[1], third]));
    await act(() => runtime.whenIdle());
    expect(pressOn(cell("customer", "2"))).toBe("left to the browser");
    expect(cell("customer")).toBeNull();
    expect(pressOn(cell("customer", "3"), 2)).toBe("prevented");
    expect(editedCell()).toBe(cell("customer", "2"));
  });

  it("is not lost to a press inside it, and saves by a press on another cell", () => {
    openByEnter("customer");
    type("Fabrikam");
    expect(pressOn(input())).toBe("left to the browser");
    expect(editedCell()).toBe(cell("customer"));
    expect(pressOn(cell("total", "2"))).toBe("left to the browser");
    expect(cellValueOf("customer")).toBe("Fabrikam");
    expect(document.activeElement).toBe(cell("total", "2"));
  });

  it("keeps the mark of a refused save on its cell while the cell is edited again, and when nothing is changed", async () => {
    answers = "refused";
    openByEnter("customer");
    type("Fabrikam");
    pressKey("Enter");
    await act(() => runtime.whenIdle());
    openByEnter("customer");
    expect(input().value).toBe("Fabrikam");
    expect(cell("customer").getAttribute("data-cell-status")).toBe("refused");
    pressKey("Enter");
    expect(cell("customer").getAttribute("data-cell-status")).toBe("refused");
    expect(commit).toHaveBeenCalledTimes(1);
  });
});

describe("text the column cannot parse", () => {
  beforeEach(() => {
    openByEnter("total");
    type("abc");
    expect(input().getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps the editor open, with its text and focus, on Tab, on Enter and on a press elsewhere", () => {
    const expectStillEdited = () => {
      expect(editedCell()).toBe(cell("total"));
      expect(document.activeElement).toBe(input());
      expect(input().value).toBe("abc");
    };
    expect(pressKey("Tab")).toBe("prevented");
    expectStillEdited();
    pressKey("Enter");
    expectStillEdited();
    expect(pressOn(cell("customer", "2"))).toBe("prevented");
    expectStillEdited();
    expect(cursorColumn()).toBe("1 total");
    expect(commit).not.toHaveBeenCalled();
  });

  it("stays when focus goes elsewhere on the page, and a refused press puts focus back in the editor", () => {
    act(() => saveButton().focus());
    expect(document.activeElement).toBe(saveButton());
    expect(editedCell()).toBe(cell("total"));
    pressOn(cell("customer", "2"));
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe("abc");
  });

  it("is saved once it is mended, and dropped by Escape", () => {
    type("1,250");
    expect(input().hasAttribute("aria-invalid")).toBe(false);
    pressKey("Enter");
    expect(cellValueOf("total")).toBe(1250);
    openByEnter("total");
    type("abc");
    pressKey("Escape");
    expect(editedCell()).toBeNull();
    expect(cellValueOf("total")).toBe(1250);
  });
});

describe("Enter in an editor on the last row of a page that is not the last", () => {
  let dispose: () => void;
  /** Draws a page of the two orders, with more after it, in place of the whole list. */
  const drawPage = async () => {
    const paged = createGridRuntime({
      schema,
      dataSource: {
        ...source,
        commit,
        fetch: async (request, signal) => ({
          ...(await source.fetch(request, signal)),
          page: { number: 1, isLast: false },
        }),
      },
    }) as unknown as ReactGridRuntime;
    dispose = () => paged.dispose();
    act(() =>
      root.render(
        <>
          <button type="button">Next</button>
          <GridRuntimeProvider key="paged" runtime={paged}>
            <NuagridRoot />
          </GridRuntimeProvider>
        </>,
      ),
    );
    await settled();
    return paged;
  };
  const nextButton = () => container.querySelector<HTMLElement>("button")!;
  afterEach(() => dispose());

  it("saves, and leaves focus on the pager's button that a listener focuses at once", async () => {
    const paged = await drawPage();
    paged.onDomNotice(({ request }) => {
      if (request.kind === "focusPager") nextButton().focus();
    });
    openByEnter("customer", "2");
    type("Fabrikam");
    pressKey("Enter");
    expect(document.activeElement).toBe(nextButton());
    expect(editedCell()).toBeNull();
    expect(commit).toHaveBeenCalledOnce();
  });

  it("keeps focus on the cell when there is no pager", async () => {
    await drawPage();
    openByEnter("customer", "2");
    type("Fabrikam");
    pressKey("Enter");
    expect(editedCell()).toBeNull();
    expect(document.activeElement).toBe(cell("customer", "2"));
  });
});

describe("focus that leaves an editor", () => {
  it("saves once when it goes elsewhere on the page, and stays there", () => {
    openByEnter("customer");
    type("Fabrikam");
    act(() => saveButton().focus());
    expect(editedCell()).toBeNull();
    expect(cellValueOf("customer")).toBe("Fabrikam");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(saveButton());
  });

  it("saves nothing when it goes to another window", () => {
    openByEnter("customer");
    type("Fabrikam");
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    hasFocusSpy.mockRestore();
    expect(editedCell()).toBe(cell("customer"));
    expect(commit).not.toHaveBeenCalled();
  });

  it("saves nothing when it goes into the editor's own list, and does when it goes on from there", () => {
    openByEnter("note");
    type("Leave at the door");
    act(() => container.querySelector<HTMLElement>("li")!.focus());
    expect(editedCell()).toBe(cell("note"));
    act(() => input().focus());
    act(() => saveButton().focus());
    expect(cellValueOf("note")).toBe("Leave at the door");
  });
});

describe("the select and lookup editors", () => {
  it.each(["status", "city"])("write nothing for Enter and Tab in an untouched cell in %s", async (colId) => {
    for (const rowKey of ["1", "2"]) {
      openByEnter(colId, rowKey);
      await settled();
      expect(options()).toHaveLength(3);
      pressKey("Enter");
      pressKey("Tab");
      expect(cursorColumn()).not.toBe(`${rowKey} ${colId}`);
    }
    await act(() => runtime.whenIdle());
    expect(commit).not.toHaveBeenCalled();
  });

  it.each([
    ["status", "Packed"],
    ["city", "ber"],
  ])(
    "keep focus and the edit while an option is pressed in %s, and save the one that is clicked",
    async (colId, chosen) => {
      openByEnter(colId);
      await settled();
      const option = options()[1];
      const list = option.closest<HTMLElement>("[data-grid-editor-list]")!;
      expect(list.contains(cell(colId))).toBe(false);
      expect(pressOn(option)).toBe("prevented");
      expect(document.activeElement).toBe(input());
      // Beside an option the browser does focus the list.
      act(() => option.parentElement!.focus());
      expect(editedCell()).toBe(cell(colId));
      expect(commit).not.toHaveBeenCalled();

      act(() => option.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
      expect(cellValueOf(colId)).toBe(chosen);
      expect(editedCell()).toBeNull();
      expect(document.activeElement).toBe(cell(colId));
      expect(cursorColumn()).toBe(`1 ${colId}`);
    },
  );

  it.each([
    ["status", "1", "ship", "Shipped"],
    ["status", "2", "ship", "Shipped"],
    ["city", "1", "cop", "cph"],
    ["city", "2", "cop", "cph"],
  ])(
    "list what the typed text finds in %s of row %s, and save the first of it by Tab",
    async (colId, rowKey, search, chosen) => {
      openByEnter(colId, rowKey);
      await settled();
      type(search);
      await settled();
      expect(options()).toHaveLength(1);
      pressKey("Tab");
      expect(cellValueOf(colId, rowKey)).toBe(chosen);
    },
  );

  // The cells hold "Packed" and "ber". "Packed" has the letter too, and is not the first that does.
  it.each([
    ["status", "p", "Enter", "Open"],
    ["status", "p", "Tab", "Open"],
    ["city", "a", "Enter", "ams"],
    ["city", "a", "Tab", "ams"],
  ])(
    "save the first match in %s when the one letter %s opens the editor and %s ends it",
    async (colId, letter, key, chosen) => {
      typeOver(cell(colId, "2"), letter);
      expect(input().value).toBe(letter);
      await settled();
      pressKey(key);
      expect(cellValueOf(colId, "2")).toBe(chosen);
    },
  );

  it.each([
    ["status", "s", "Shipped"],
    ["city", "b", "ber"],
  ])("write nothing in an empty cell in %s once the typed text is deleted", async (colId, letter, chosen) => {
    typeOver(cell(colId), letter);
    await settled();
    type("");
    await settled();
    pressKey("Enter");
    pressKey("Tab");
    expect(cellValueOf(colId)).toBeNull();
    expect(commit).not.toHaveBeenCalled();

    // Text typed after the deletion finds its match again.
    typeOver(cell(colId), letter);
    await settled();
    type("");
    await settled();
    pressKey("Enter");
    type(letter);
    await settled();
    pressKey("Enter");
    expect(cellValueOf(colId)).toBe(chosen);
  });

  it("list only the matches when the letter typed over a select is the label it holds", async () => {
    typeOver(cell("size"), "m");
    await settled();
    expect(options().map((option) => option.textContent)).toEqual(["M"]);
    pressKey("Enter");
    expect(editedCell()).toBeNull();
    expect(cellValueOf("size")).toBe("M");
  });

  it.each([
    ["status", "Open"],
    ["city", "ams"],
  ])("save the option an arrow key highlights in %s by Enter, and go down", async (colId, chosen) => {
    openByEnter(colId);
    await settled();
    pressKey("ArrowDown");
    await settled();
    pressKey("Enter");
    expect(cellValueOf(colId)).toBe(chosen);
    expect(cursorColumn()).toBe(`2 ${colId}`);
    expect(editedCell()).toBeNull();
  });

  it.each(["status", "city"])(
    "end the edit by Escape and by the option the cell already holds in %s",
    async (colId) => {
      openByEnter(colId, "2");
      await settled();
      pressKey("Escape");
      expect(editedCell()).toBeNull();
      pressKey("Enter");
      await settled();
      const held = options().find((option) => option.getAttribute("aria-selected") === "true")!;
      act(() => held.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
      expect(editedCell()).toBeNull();
      expect(commit).not.toHaveBeenCalled();
    },
  );
});

describe("the other editors", () => {
  it("shows a percentage as its cell does and stores the fraction", () => {
    openByEnter("packed");
    expect(input().value).toBe("40");
    pressKey("Enter");
    expect(commit).not.toHaveBeenCalled();
    openByEnter("packed");
    type("7.5%");
    pressKey("Enter");
    expect(cellValueOf("packed")).toBe(0.075);
  });

  it("saves a date, clears one, and does not save one typed in part", () => {
    openByEnter("shipBy");
    expect(input().value).toBe("2026-12-09");
    type("2026-12-24");
    pressKey("Enter");
    expect(cellValueOf("shipBy")).toBe("2026-12-24");

    openByEnter("shipBy");
    const validity = vi.spyOn(input(), "validity", "get").mockReturnValue({ badInput: true } as ValidityState);
    type("");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(pressKey("Tab")).toBe("prevented");
    expect(editedCell()).toBe(cell("shipBy"));
    validity.mockRestore();
    pressKey("Delete");
    pressKey("Tab");
    expect(cellValueOf("shipBy")).toBeNull();
  });

  it("leaves the character typed over a date to the browser, which types it into the date input", () => {
    pressOn(cell("shipBy"));
    expect(pressKey("1")).toBe("left to the browser");
    expect(document.activeElement).toBe(input());
    pressKey("Escape");

    pressOn(cell("customer"));
    expect(pressKey("1")).toBe("prevented");
  });

  it("shows a timestamp to the minute, and keeps its seconds when nothing is changed", () => {
    openByEnter("placed");
    expect(input().value).toMatch(/^2026-12-0\d \d\d:\d\d$/);
    pressKey("Enter");
    expect(cellValueOf("placed")).toBe("2026-12-01T10:30:45Z");
    openByEnter("placed");
    type("2026-12-02T08:00:00Z");
    pressKey("Enter");
    expect(cellValueOf("placed")).toBe("2026-12-02T08:00:00Z");
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flips a checkbox by Space, Enter or a double press, with focus on the cell", () => {
    pressOn(cell("paid"));
    pressKey(" ");
    expect(cellValueOf("paid")).toBe(true);
    pressKey("Enter");
    expect(cellValueOf("paid")).toBe(false);
    pressOn(cell("paid"), 2);
    expect(cellValueOf("paid")).toBe(true);
    expect(editedCell()).toBeNull();
    expect(document.activeElement).toBe(cell("paid"));
  });
});
