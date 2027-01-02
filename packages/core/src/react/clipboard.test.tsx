// @vitest-environment happy-dom
// Copy and paste as a user does them, through the real grid over rows in memory.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addExpansionControl,
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  GridRuntimeProvider,
  identifier,
  lookupValue,
  NuagridRoot,
  number,
  percentage,
  placePaste,
  rowCount,
  rowsBetween,
  rowsOfText,
  select,
  text,
  topics,
  type DataSource,
  type GridSchema,
  type LookupSource,
  type PlacedPaste,
  type ReactGridRuntime,
  type RowNode,
} from "./index";
import { rowKeyOf } from "../index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Two cities have one name, and the last is closed. */
const cities = [
  { value: "ams", label: "Amsterdam" },
  { value: "ber", label: "Berlin" },
  { value: "ny1", label: "Newport" },
  { value: "ny2", label: "Newport" },
  { value: "oslo", label: "Oslo", isDisabled: true },
];
/** The cities whose labels the page has, which come only when they are asked for. */
const loadedCities = new Map<unknown, (typeof cities)[number]>();
const cityLookup: LookupSource = {
  valueLookup: {
    getEntryForValue: (value) => loadedCities.get(value),
    loadMissingEntries: async () => cities.forEach((city) => loadedCities.set(city.value, city)),
    subscribeEntriesChanged: () => () => {},
  },
  searchLookup: { search: (request) => searchCities(request?.searchText ?? "") },
};
const searchCities = vi.fn<(text: string) => Promise<{ entries: typeof cities }>>();
const columns = [
  addExpansionControl(identifier({ id: "number", name: "Order" })),
  lookupValue({ id: "city", name: "City", ...cityLookup }),
  select({
    id: "status",
    name: "Status",
    options: [
      { value: "open", label: "Open" },
      { value: "sent", label: "Shipped" },
    ],
    edit: { canEdit: (row) => !row.values.isPosted },
  }),
  number({ id: "amount", name: "Amount" }),
  text({ id: "note", name: "Note", edit: "default" }),
  percentage({ id: "share", name: "Share" }),
  text({ id: "customer", name: "Customer", isBackspaceCellClearDisabled: true }),
];
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { name: "orders", childLevels: [], options: { canCreateDrafts: true }, columns },
  },
};
const path = createRootPath("orders");
const order = (rowKey: string, amount: number, others = {}): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { number: `SO-${rowKey}`, status: "open", amount, note: `note ${rowKey}`, ...others },
});
/** A heading, orders 1 and 2, their subtotal, and orders 3 and 4. Order 4 is posted, so its status is locked. A blank row ends the list. */
const nodes: readonly RowNode[] = [
  {
    rowKey: "retail",
    levelName: "orders",
    kind: "group-header",
    group: { colId: "status", key: "retail", label: "Retail", count: 2 },
    values: { amount: 3250 },
  },
  order("1", 1250, { share: 0.07, city: "ams" }),
  order("2", 2000),
  { rowKey: "subtotal", levelName: "orders", kind: "summary", values: { amount: 3250 } },
  order("3", 30),
  order("4", 40, { isPosted: true }),
];

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;
let commit: ReturnType<typeof vi.fn<NonNullable<DataSource["commit"]>>>;
const onPasted = vi.fn<(placed: PlacedPaste) => void>();

beforeEach(async () => {
  loadedCities.clear();
  searchCities.mockReset().mockImplementation(async (text) => ({
    entries: cities.filter(({ label }) => label.includes(text)),
  }));
  onPasted.mockReset();
  const source = createInMemoryDataSource(nodes);
  commit = vi.fn(source.commit!);
  runtime = createGridRuntime({ schema, dataSource: { ...source, commit } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot onPasted={onPasted} />
      </GridRuntimeProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
  vi.restoreAllMocks();
});

const listedRows = () => {
  const rows = runtime.read(topics.listedRows(path))!;
  return rowsBetween(rows, 0, rowCount(rows));
};
const rowIdOf = (rowKey: string) => listedRows().find(({ id }) => rowKeyOf(id) === rowKey)!.id;
/** Puts the cursor on a cell, and extends the range from it to another. */
function highlight(rowKey: string, colId: string, toRowKey = rowKey, toColId = colId): void {
  act(() => {
    runtime.dispatch({ do: "moveCursor", to: { rowId: rowIdOf(rowKey), colId } });
    if (toRowKey === rowKey && toColId === colId) return;
    expect(runtime.dispatch({ do: "extendRange", rowId: rowIdOf(toRowKey), colId: toColId }).ok).toBe(true);
  });
}
const valuesOf = (colId: string) => listedRows().map((row) => row.values[colId]);
function sendClipboardEvent(type: "copy" | "paste", clipboardText = ""): Event {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", clipboardText);
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData });
  act(() => void document.activeElement!.dispatchEvent(event));
  return event;
}
/** Copies, and returns the text handed to the clipboard, or null when the copy was left to the browser. */
async function copy(): Promise<string | null> {
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  if (!sendClipboardEvent("copy").defaultPrevented) return null;
  const [[[item]]] = write.mock.calls;
  return (await item.getType("text/plain")).text();
}
async function paste(clipboardText: string): Promise<Event> {
  const event = sendClipboardEvent("paste", clipboardText);
  await act(() => runtime.whenIdle());
  return event;
}

describe("copy", () => {
  it("takes the cursor's cell when nothing is highlighted", async () => {
    highlight("1", "amount");
    expect(await copy()).toBe("1250\n");
  });

  it("has a line for each row of the range, the group's heading and the subtotal too", async () => {
    highlight("retail", "number", "subtotal", "amount");
    expect(await copy()).toBe("Retail\t\t\t3250\nSO-1\tAmsterdam\tOpen\t1250\nSO-2\t\tOpen\t2000\n\t\t\t3250\n");
  });

  it("loads the labels of a lookup column before it writes them", async () => {
    highlight("1", "city");
    // As for a row out of view, whose cell has not asked for its label.
    loadedCities.clear();
    expect(await copy()).toBe("Amsterdam\n");
  });

  it("writes the ids of a lookup column when their labels do not load", async () => {
    highlight("1", "city");
    loadedCities.clear();
    vi.spyOn(cityLookup.valueLookup, "loadMissingEntries").mockRejectedValue(new Error("offline"));
    expect(await copy()).toBe("ams\n");
  });

  it("gives a value that is not saved yet as it is shown", async () => {
    commit.mockReturnValue(new Promise(() => {}));
    act(() => void runtime.writeCells(path, [{ rowKey: "1", colId: "note", value: "typed" }]));
    highlight("1", "note");
    expect(await copy()).toBe("typed\n");
  });

  it("is the browser's own in an open editor, and where text is marked in the cell", async () => {
    highlight("1", "note");
    document.getSelection()!.selectAllChildren(document.activeElement!);
    expect(await copy()).toBeNull();
    document.getSelection()!.removeAllRanges();
    act(() => void runtime.openEdit({ kind: "enter" }));
    expect(await copy()).toBeNull();
  });

  it("tells the host when the browser refuses the clipboard", async () => {
    const onError = vi.fn();
    runtime.on("error", onError);
    vi.spyOn(navigator.clipboard, "write").mockRejectedValue(new Error("not allowed"));
    highlight("1", "note");
    sendClipboardEvent("copy");
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(new Error("not allowed")));
  });
});

describe("paste", () => {
  it("puts what was copied into other cells as the same values, in one commit", async () => {
    act(() => void runtime.writeCells(path, [{ rowKey: "1", colId: "status", value: "sent" }]));
    highlight("1", "status", "1", "share");
    const copied = (await copy())!;
    expect(copied).toBe("Shipped\t1250\tnote 1\t7%\n");
    commit.mockClear();
    highlight("2", "status");
    expect((await paste(copied)).defaultPrevented).toBe(true);
    expect(["status", "amount", "note", "share"].map((colId) => valuesOf(colId)[2])).toEqual([
      "sent",
      1250,
      "note 1",
      0.07,
    ]);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("fills a range with one value, and hands the host what did not go in", async () => {
    highlight("1", "status", "4", "status");
    await paste("Shipped\n");
    expect(valuesOf("status")).toEqual([undefined, "sent", "sent", undefined, "sent", "open", undefined]);
    expect(onPasted).toHaveBeenCalledTimes(1);
    expect(onPasted.mock.calls[0][0].cells).toHaveLength(3);
    expect(onPasted.mock.calls[0][0].skipped).toEqual([
      { text: "Shipped", rowId: rowIdOf("subtotal"), colId: "status", why: "notEditable" },
      { text: "Shipped", rowId: rowIdOf("4"), colId: "status", why: "notEditable" },
    ]);
  });

  it("writes to the rows that are left, adds none, and skips the other lines", async () => {
    highlight("4", "note");
    await paste("a\nb\nc\nd\ne\n");
    expect(valuesOf("note").slice(-2)).toEqual(["a", undefined]);
    expect(valuesOf("note")).toHaveLength(7);
    expect(onPasted.mock.calls[0][0].skipped).toEqual(
      ["b", "c", "d", "e"].map((text) => ({ text, rowId: null, colId: "note", why: "noCell" })),
    );
  });

  it("fills in the blank row when the cursor is on it, and adds no row for the other lines", async () => {
    const blankRow = listedRows().at(-1)!;
    highlight(rowKeyOf(blankRow.id), "amount");
    await paste("75\tfirst\n80\tsecond\n");
    expect(valuesOf("amount").slice(-3)).toEqual([40, 75, undefined]);
    expect(valuesOf("note").slice(-3)).toEqual(["note 4", "first", undefined]);
    expect(onPasted.mock.calls[0][0].skipped.map(({ text, why }) => `${text} ${why}`)).toEqual([
      "80 noCell",
      "second noCell",
    ]);
    // It is a new row like one that was typed, which is saved when the cursor leaves it.
    expect(commit).not.toHaveBeenCalled();
    highlight("1", "amount");
    await act(() => runtime.whenIdle());
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when no value can go in, and still tells the host", async () => {
    highlight("4", "status");
    await paste("Shipped");
    expect(commit).not.toHaveBeenCalled();
    expect(onPasted).toHaveBeenCalledTimes(1);
  });

  it("searches a lookup for each pasted label, and writes nothing until every answer is there", async () => {
    let answer = () => {};
    searchCities.mockImplementation(async (text) => {
      if (text === "Berlin") await new Promise<void>((resolve) => (answer = resolve));
      return { entries: cities.filter(({ label }) => label.includes(text)) };
    });
    highlight("1", "city");
    await paste("Amsterdam\nBerlin\n");
    expect(commit).not.toHaveBeenCalled();
    // The user goes on while the server searches.
    highlight("4", "note");
    await act(async () => answer());
    expect(valuesOf("city")).toEqual([undefined, "ams", "ber", undefined, undefined, undefined, undefined]);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(onPasted).toHaveBeenCalledTimes(1);
  });

  it("skips a label that no city has, that two have, that of a disabled one, and one whose search failed", async () => {
    searchCities.mockImplementation(async (text) => {
      if (text === "Berlin") throw new Error("offline");
      return { entries: cities.filter(({ label }) => label.includes(text)) };
    });
    highlight("1", "city");
    for (const label of ["Amster", "Newport", "Oslo", "Berlin"]) await paste(label);
    expect(commit).not.toHaveBeenCalled();
    expect(onPasted.mock.calls.flatMap(([{ skipped }]) => skipped.map(({ text, why }) => `${text} ${why}`))).toEqual([
      "Amster notParsed",
      "Newport notParsed",
      "Oslo notParsed",
      "Berlin notParsed",
    ]);
  });

  it("is the browser's own in an open editor", async () => {
    highlight("1", "note");
    act(() => void runtime.openEdit({ kind: "enter" }));
    expect((await paste("x")).defaultPrevented).toBe(false);
    expect(onPasted).not.toHaveBeenCalled();
    expect(valuesOf("note")[1]).toBe("note 1");
  });
});

describe("placePaste", () => {
  const place = (clipboardText: string) => placePaste(runtime, rowsOfText(clipboardText))!;
  /** The cells written to, as "row column value". */
  const placed = async (clipboardText: string) =>
    (await place(clipboardText)).cells.map(({ rowKey, colId, value }) => `${rowKey} ${colId} ${value}`);

  it("repeats a block that fits the range a whole number of times both ways", async () => {
    highlight("1", "amount", "2", "note");
    expect(await placed("5")).toEqual(["1 amount 5", "1 note 5", "2 amount 5", "2 note 5"]);
    highlight("1", "note", "3", "note");
    expect(await placed("a\nb\n")).toEqual(["1 note a", "2 note b", "3 note b"]);
  });

  it("writes any other block once from the range's top left corner, whichever end the cursor is on", async () => {
    highlight("2", "note", "1", "amount");
    expect(await placed("1\n2\n3\n4\n")).toEqual(["1 amount 1", "2 amount 2", "3 amount 4"]);
  });

  it("skips text that the column cannot read, and a column beyond the last", async () => {
    highlight("3", "amount");
    expect((await place("abc\tfine\n")).skipped).toEqual([
      { text: "abc", rowId: rowIdOf("3"), colId: "amount", why: "notParsed" },
    ]);
    highlight("3", "customer");
    expect((await place("Harbor\tx\n")).skipped).toEqual([
      { text: "x", rowId: rowIdOf("3"), colId: null, why: "noCell" },
    ]);
  });

  it("empties a cell with an empty field, but not in a column that may not be empty", async () => {
    highlight("3", "share");
    expect(await place("\t\n")).toMatchObject({
      cells: [{ rowKey: "3", colId: "share", value: null }],
      skipped: [{ text: "", rowId: rowIdOf("3"), colId: "customer", why: "notParsed" }],
    });
  });

  it("places nothing without a cursor's cell", () => {
    act(() => void runtime.dispatch({ do: "moveCursor", to: null }));
    expect(placePaste(runtime, [["x"]])).toBeNull();
  });
});
