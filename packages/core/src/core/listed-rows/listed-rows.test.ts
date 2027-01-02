import { describe, expect, it } from "vitest";
import { NodeArrangement, NodeTable } from "../node-table";
import {
  createDraftKey,
  depthOf,
  LevelPath,
  RowId,
  type CellWriteState,
  type DraftRow,
  type PendingRow,
  type PendingWrites,
  type RowKey,
  type RowNode,
  type Saved,
} from "../shared";
import { ListedRows } from "./index";

const orders = LevelPath.root("orders");
const order = (rowKey: string, total: number, status = "open"): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total, status },
});
const idOf = (rowKey: string) => RowId.createForEntity(orders, rowKey);

const SAVING: CellWriteState = { status: "saving" };
/** A write to each total that is not saved. */
const pendingTotals = (totals: Readonly<Record<string, number>>, state: CellWriteState = SAVING): PendingWrites => ({
  cells: new Map(
    Object.entries(totals).map(([rowKey, value], writeId) => [rowKey, new Map([["total", { writeId, value, state }]])]),
  ),
  removes: new Map(),
  drafts: [],
});
const NOTHING_PENDING = pendingTotals({});
const ROW_7: ReadonlySet<string> = new Set(["7"]);
const savedTotal = (rowKey: string, total: number): Saved => ({
  kind: "values",
  path: orders,
  rowKey,
  values: { total },
});

/** What the level asks for in the tests that are not about it. */
const WHOLE_LIST = { query: {}, page: { number: 1 } };

/** The rows after an answer that brings `nodes`. */
function answered(rows: ListedRows, nodes: unknown, userEditsSavedDuringFetch: readonly Saved[] = []): ListedRows {
  const made = ListedRows.replaceNodes(rows, WHOLE_LIST, { nodes }, userEditsSavedDuringFetch, "every", null);
  if (!made.ok) throw made.error;
  return made.rows;
}
const NOT_LOADED = ListedRows.create(orders);
const loaded = answered(NOT_LOADED, [order("7", 10), order("8", 30)]);
/** What a row is read from. */
const sourceOf = (rows: ListedRows, rowId: RowId) => {
  const row = ListedRows.byId(rows, rowId);
  return row && "source" in row ? row.source : undefined;
};
const keysOf = (rows: ListedRows) =>
  ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => RowId.rowKey(id));
const ENTRY = createDraftKey(1);
const total = (rowKey: string): RowNode => ({ rowKey, levelName: "orders", kind: "summary", values: {} });
const totalsOf = (rows: ListedRows) =>
  ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id, values }) => [RowId.rowKey(id), values.total]);

describe("rows of which a collapsed one hides some", () => {
  it("are not gone through when only values change, by a save or by an answer", () => {
    const under = (node: RowNode): RowNode => ({ ...node, depth: 1 });
    const nodes = [order("7", 10), under(order("8", 30)), order("9", 50)];
    const { rows } = ListedRows.relist(answered(NOT_LOADED, nodes), (rowId) => rowId !== idOf("7"));
    // Whoever goes through the rows asks which are expanded.
    const neverAsked = () => {
      throw new Error("the rows were gone through");
    };
    const saved = ListedRows.putSaved(rows, [savedTotal("8", 31)], neverAsked).rows;
    expect(ListedRows.byId(saved, idOf("8"))?.values.total).toBe(31);
    const answer = ListedRows.replaceNodes(
      saved,
      WHOLE_LIST,
      { nodes: [order("7", 11), under(order("8", 32)), order("9", 50)] },
      [],
      neverAsked,
      null,
    );
    if (!answer.ok) throw answer.error;
    expect(totalsOf(answer.rows)).toEqual([
      ["7", 11],
      ["9", 50],
    ]);
    expect(ListedRows.byId(answer.rows, idOf("8"))?.values.total).toBe(32);
  });

  it("say which listed row hides a nested hidden row, leave summaries out of ancestors, and ignore non-existent rows", () => {
    const nodes: RowNode[] = [
      { ...order("a", 1), depth: 0 },
      { ...order("sum", 2), kind: "summary", variant: "subtotal", depth: 1 },
      { ...order("b", 3), depth: 2 },
      { ...order("c", 4), depth: 3 },
    ];
    const allOpen = answered(NOT_LOADED, nodes);
    const { rows } = ListedRows.relist(allOpen, (rowId) => rowId !== idOf("a") && rowId !== idOf("b"));

    expect(ListedRows.rowIdsAbove(rows, idOf("c"))).toEqual([idOf("b"), idOf("a")]);
    expect(ListedRows.rowIdHiding(rows, idOf("c"))).toBe(idOf("a"));
    expect(ListedRows.isHidden(rows, idOf("c"))).toBe(true);
    expect(ListedRows.isHidden(rows, idOf("missing"))).toBe(false);
    // Changing expansion of a row that is itself hidden lists nothing new.
    expect(ListedRows.relist(rows, (rowId) => rowId !== idOf("a"))).toEqual({ rows, change: null });
  });
});

describe("reading listed rows by id, reference and range", () => {
  it("matches ids by level and kind, keeps reference variants, and clamps negative range starts", () => {
    const summary: RowNode = { ...order("7", 10), kind: "summary", variant: "opening" };
    const rows = answered(NOT_LOADED, [summary, order("8", 30)]);
    const summaryId = RowId.create(orders, "summary", "7");
    const otherLevelId = RowId.createForEntity(LevelPath.root("invoices"), "8");

    expect(ListedRows.positionOf(rows, summaryId)).toBe(0);
    expect(ListedRows.positionOf(rows, idOf("7"))).toBe(-1);
    expect(ListedRows.positionOf(rows, otherLevelId)).toBe(-1);
    expect(ListedRows.referencesBetween(ListedRows.sequence(rows), -2, 1)).toEqual([
      { id: summaryId, kind: "summary", variant: "opening" },
    ]);
  });
});

describe("where the listed rows stand among their siblings", () => {
  it("counts the rows at one depth up to the next shallower row, and leaves out hidden rows", () => {
    // Each row is its key and its depth. A row can stand two steps in from the one above it.
    const nodes = "a0 b1 c2 d2 e1 f0 g2 h1".split(" ").map((each) => ({
      ...order(each[0], 0),
      depth: Number(each[1]),
    }));
    const placesIn = (rows: ListedRows) => {
      const { numbers, counts } = ListedRows.siblingPlaces(ListedRows.sequence(rows));
      return [...numbers].map((number, position) => `${number}/${counts[position]}`).join(" ");
    };
    const rows = answered(NOT_LOADED, nodes);
    expect(placesIn(rows)).toBe("1/2 1/2 1/2 2/2 2/2 2/2 1/1 1/1");
    expect(placesIn(ListedRows.relist(rows, (rowId) => rowId !== idOf("a")).rows)).toBe("1/2 2/2 1/1 1/1");
    expect(placesIn(NOT_LOADED)).toBe("");
  });
});

describe("a save the data source confirmed", () => {
  it("is in the row from then on, whose other values stay, and changes nothing when values already match", () => {
    const { rows, change } = ListedRows.putSaved(loaded, [savedTotal("7", 20)], "every");
    expect(ListedRows.byId(rows, idOf("7"))?.values).toEqual({ total: 20, status: "open" });
    expect(change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(sourceOf(rows, idOf("8"))).toBe(sourceOf(loaded, idOf("8")));
    expect(ListedRows.sequence(rows)).toBe(ListedRows.sequence(loaded));
    expect(ListedRows.putSaved(rows, [savedTotal("7", 20)], "every")).toEqual({ rows, change: null });
  });

  it("does not load a level that no answer has loaded, and adds no row to one", () => {
    expect(ListedRows.putSaved(NOT_LOADED, [savedTotal("7", 20)], "every")).toEqual({ rows: NOT_LOADED, change: null });
    expect(ListedRows.isLoaded(NOT_LOADED)).toBe(false);
    expect(ListedRows.putSaved(loaded, [savedTotal("9", 20)], "every").rows).toBe(loaded);
  });

  it("is put on an answer that may have been read before it", () => {
    const saved = ListedRows.putSaved(loaded, [savedTotal("7", 20)], "every").rows;
    expect(
      totalsOf(answered(saved, [order("7", 15), order("8", 31)], [savedTotal("7", 18), savedTotal("7", 20)])),
    ).toEqual([
      ["7", 20],
      ["8", 31],
    ]);
    // An answer to a later request says what the row has.
    expect(totalsOf(answered(saved, [order("7", 15)]))).toEqual([["7", 15]]);
  });

  it("leaves the row where it is in a sorted list, until the data source sorts it again", () => {
    const made = NodeTable.create([order("7", 10), order("8", 30)]);
    if (!made.ok) throw new Error(made.problem);
    const byTotal = NodeArrangement.arrange(made.table, {
      compare: (a, b) => Number(a.values.total) - Number(b.values.total),
    });
    const { rows, change } = ListedRows.putSaved(answered(NOT_LOADED, byTotal), [savedTotal("7", 40)], "every");
    expect(totalsOf(rows)).toEqual([
      ["7", 40],
      ["8", 30],
    ]);
    expect(change).toEqual({ kind: "values", rowIds: [idOf("7")] });
  });
});

describe("the row that the cursor stays on, when a data source's filter leaves it out", () => {
  const made = NodeTable.create([order("7", 10), order("8", 30), order("9", 50, "shipped")]);
  if (!made.ok) throw new Error(made.problem);
  const isOpen = ({ values }: RowNode) => values.status === "open";
  const filtered = NodeArrangement.arrange(made.table, { isIncluded: isOpen });
  const answeredFor = (rows: ListedRows, nodes: unknown, rowKeyCursorStaysOn: RowKey | null) => {
    const replaced = ListedRows.replaceNodes(rows, WHOLE_LIST, { nodes }, [], "every", rowKeyCursorStaysOn);
    if (!replaced.ok) throw replaced.error;
    return replaced;
  };
  const before = answered(NOT_LOADED, [order("9", 50), order("7", 10), order("8", 30)]);

  it("is listed where it stood, as it was, and takes a save, until it is taken out", () => {
    const { rows } = answeredFor(before, filtered, "9");
    expect(ListedRows.rowKeyListedForCursor(rows)).toBe("9");
    expect(ListedRows.positionOf(rows, idOf("9"))).toBe(0);
    const saved = ListedRows.putSaved(rows, [savedTotal("9", 55)], "every").rows;
    expect(totalsOf(saved)).toEqual([
      ["9", 55],
      ["7", 10],
      ["8", 30],
    ]);
    const { rows: after, change } = ListedRows.removeRowListedForCursor(saved, "every");
    expect(change).toEqual({ kind: "sequence" });
    expect(totalsOf(after)).toEqual([
      ["7", 10],
      ["8", 30],
    ]);
    expect(ListedRows.removeRowListedForCursor(after, "every")).toEqual({ rows: after, change: null });
  });

  it("does not keep another row that the filter left out from being listed when its save is confirmed", () => {
    const held = answeredFor(answered(NOT_LOADED, [order("7", 10), order("6", 20)]), filtered, "6").rows;
    const { rows } = ListedRows.putSaved(held, [{ kind: "insert", path: orders, node: order("9", 55) }], "every");
    expect(totalsOf(rows)).toEqual([
      ["7", 10],
      ["8", 30],
      ["6", 20],
      ["9", 55],
    ]);
    expect(ListedRows.byId(rows, idOf("9"))?.values.total).toBe(55);
  });

  it("stands under the row it was under and never under another, and takes no row from another", () => {
    // Each row is its key and its depth. The cursor is on X.
    const nodesOf = (outline: string) =>
      outline.split(" ").map((each) => ({ ...order(each[0], 0), depth: Number(each[1]) }));
    const outlineAfter = (previous: string, answer: string) => {
      const { rows } = answeredFor(answered(NOT_LOADED, nodesOf(previous)), nodesOf(answer), "X");
      return ListedRows.between(rows, 0, ListedRows.count(rows))
        .map((row) => RowId.rowKey(row!.id) + depthOf((row as { readonly source: RowNode }).source))
        .join(" ");
    };
    // Its group came first, and last with nothing left in it.
    expect(outlineAfter("G0 a1 H0 X1", "H0 b1 G0 a1")).toBe("H0 b1 X1 G0 a1");
    expect(outlineAfter("G0 X1 H0 b1", "H0 b1 G0")).toBe("H0 b1 G0 X1");
    // A row that was in another group came into its own: that says nothing of where X stood in it.
    expect(outlineAfter("G0 a1 X1 H0 w1", "G0 w1 a1")).toBe("G0 w1 a1 X1");
    // Its group went, and the row that was below it there came into another.
    expect(outlineAfter("G0 X1 z1 H0 w1", "H0 w1 z1 v1")).toBe("X0 H0 w1 z1 v1");
  });

  it("stands above a total that the answer brings, and so does the entry row", () => {
    const stayingOnB = (previous: readonly RowNode[], nodes: readonly RowNode[]) => {
      const rows = answered(ListedRows.create(orders, undefined, ENTRY), previous);
      const made = ListedRows.replaceNodes(rows, WHOLE_LIST, { nodes }, [], "every", "b");
      if (!made.ok) throw made.error;
      return keysOf(made.rows);
    };
    const [a, b] = [order("a", 1), order("b", 2)];
    expect(stayingOnB([a, b], [a, total("Total")])).toEqual(["a", "b", ENTRY, "Total"]);
    // The total has another key each time, so it is not a row that "b" was above.
    expect(stayingOnB([a, b, total("Total 1")], [a, total("Total 2")])).toEqual(["a", "b", ENTRY, "Total 2"]);
    expect(stayingOnB([b, total("Total")], [total("Total")])).toEqual(["b", ENTRY, "Total"]);
    // "b" is deeper than the summary above it, which is no parent of it.
    const deepB = { ...b, depth: 1 };
    expect(stayingOnB([total("Total"), deepB], [a, total("Total")])).toEqual(["a", "b", ENTRY, "Total"]);
  });

  it("is named by a change that only begins or ends its being left out", () => {
    const nodes = [order("7", 10), order("8", 30)];
    const loaded = answered(NOT_LOADED, nodes);
    const begun = answeredFor(loaded, nodes.slice(1), "7");
    expect(begun.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.sequence(begun.rows)).toBe(ListedRows.sequence(loaded));
    const ended = answeredFor(begun.rows, nodes, "7");
    expect(ended.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.rowKeyListedForCursor(ended.rows)).toBeNull();
  });
});

describe("a new row that is saved, and a remove that is", () => {
  const savedRow = (node: RowNode): Saved => ({ kind: "insert", path: orders, node });
  const removed = (rowKey: string): Saved => ({ kind: "remove", path: orders, rowKey });

  it("put the row at the end of the level's own, and take the one row out", () => {
    const inserted = ListedRows.putSaved(loaded, [savedRow(order("9", 5))], "every");
    expect(inserted.change).toEqual({ kind: "sequence" });
    expect(totalsOf(inserted.rows)).toEqual([
      ["7", 10],
      ["8", 30],
      ["9", 5],
    ]);
    const { rows, change } = ListedRows.putSaved(inserted.rows, [removed("8")], "every");
    expect(change).toEqual({ kind: "sequence" });
    expect(totalsOf(rows)).toEqual([
      ["7", 10],
      ["9", 5],
    ]);
  });

  it("go in together as one change, a row's several saves as one row, and a save of what is gone by then as none", () => {
    const saves = [
      savedTotal("7", 11),
      savedRow(order("9", 5)),
      savedRow(order("10", 6)),
      { ...savedTotal("7", 0), values: { status: "shipped" } },
      savedTotal("9", 50),
      removed("8"),
      savedTotal("8", 31),
    ];
    const { rows, change } = ListedRows.putSaved(
      answered(loaded, [order("7", 10), order("8", 30), total("Total")]),
      saves,
      "every",
    );
    expect(change).toEqual({ kind: "sequence" });
    const expected = [
      ["7", 11],
      ["9", 50],
      ["10", 6],
      ["Total", undefined],
    ];
    expect(totalsOf(rows)).toEqual(expected);
    expect(ListedRows.byId(rows, idOf("7"))?.values.status).toBe("shipped");
    // The same when they were saved while the rows were fetched.
    expect(totalsOf(answered(loaded, [order("7", 10), order("8", 30), total("Total")], saves))).toEqual(expected);
  });

  it("change nothing twice when a fetch read them first", () => {
    const { rows, change } = ListedRows.putSaved(loaded, [savedRow(order("7", 11))], "every");
    expect(change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(totalsOf(rows)).toEqual([
      ["7", 11],
      ["8", 30],
    ]);
    expect(ListedRows.putSaved(loaded, [removed("9")], "every")).toEqual({ rows: loaded, change: null });
  });

  it("are put on an answer that may have been read before them", () => {
    const saves = [savedRow(order("9", 5)), removed("7")];
    expect(totalsOf(answered(loaded, [order("7", 10), order("8", 30)], saves))).toEqual([
      ["8", 30],
      ["9", 5],
    ]);
  });

  it("go where the data source's sort puts the row", () => {
    const made = NodeTable.create([order("7", 10), order("8", 30)]);
    if (!made.ok) throw new Error(made.problem);
    const byTotal = NodeArrangement.arrange(made.table, {
      compare: (a, b) => Number(a.values.total) - Number(b.values.total),
    });
    const { rows } = ListedRows.putSaved(answered(NOT_LOADED, byTotal), [savedRow(order("9", 20))], "every");
    expect(totalsOf(rows)).toEqual([
      ["7", 10],
      ["9", 20],
      ["8", 30],
    ]);
  });
});

describe("the summary rows that end a level", () => {
  const draft: DraftRow = { rowKey: createDraftKey(2), writeId: 1, values: { total: 5 }, state: { status: "editing" } };
  const listNewRowsOver = (nodes: unknown) =>
    answered(ListedRows.create(orders, { ...NOTHING_PENDING, drafts: [draft] }, ENTRY), nodes);
  const [a, b] = [order("a", 1), order("b", 2)];
  const savedNew: Saved = { kind: "insert", path: orders, node: order("new", 5) };

  it.each<[string, readonly RowNode[], readonly string[]]>([
    ["a total", [a, b, total("Total")], ["a", "b", draft.rowKey, ENTRY, "Total"]],
    ["two of them", [a, total("Tax"), total("Total")], ["a", draft.rowKey, ENTRY, "Tax", "Total"]],
    [
      "an opening balance and a total",
      [total("Opening"), a, total("Total")],
      ["Opening", "a", draft.rowKey, ENTRY, "Total"],
    ],
    ["only an opening balance", [total("Opening"), a], ["Opening", "a", draft.rowKey, ENTRY]],
    ["the subtotal of a group", [a, { ...total("Subtotal"), depth: 1 }], ["a", "Subtotal", draft.rowKey, ENTRY]],
    // Nothing says which of the two is the opening balance.
    ["two balances and no record", [total("Opening"), total("Closing")], [draft.rowKey, ENTRY, "Opening", "Closing"]],
  ])("are below the new rows and the entry row: %s", (_what, nodes, expected) => {
    const rows = listNewRowsOver(nodes);
    expect(keysOf(rows)).toEqual(expected);
    // The same order by every other way of reading it.
    const sequence = ListedRows.sequence(rows);
    const references = ListedRows.referencesBetween(sequence, 0, ListedRows.count(sequence));
    expect(references.map(({ id }) => RowId.rowKey(id))).toEqual(expected);
    expect(ListedRows.idsAmong(rows, "all")).toEqual(references.map(({ id }) => id));
    references.forEach(({ id }, position) => {
      expect(ListedRows.positionOf(rows, id)).toBe(position);
      expect(ListedRows.referencesBetween(sequence, position, position + 1)).toEqual([references[position]]);
    });
    expect(ListedRows.nearestCursorRowId(rows, expected.length, "down", "cell")).toBeUndefined();
    expect(ListedRows.nearestCursorRowId(rows, -1, "up", "cell")).toBeUndefined();
  });

  it("are below a new row that is saved, whether the save comes after an answer or during its fetch", () => {
    const nodes = [a, total("Tax"), total("Total")];
    const expected = ["a", "new", "Tax", "Total"];
    expect(keysOf(ListedRows.putSaved(answered(NOT_LOADED, nodes), [savedNew], "every").rows)).toEqual(expected);
    expect(keysOf(answered(NOT_LOADED, nodes, [savedNew]))).toEqual(expected);
  });

  it("are found after the removes that were saved before a new row, so an opening balance left alone is below it", () => {
    const nodes = [total("Opening"), a];
    const saves: readonly Saved[] = [{ kind: "remove", path: orders, rowKey: "a" }, savedNew];
    const oneAtATime = saves.reduce(
      (rows, saved) => ListedRows.putSaved(rows, [saved], "every").rows,
      answered(NOT_LOADED, nodes),
    );
    expect(keysOf(oneAtATime)).toEqual(["new", "Opening"]);
    expect(keysOf(ListedRows.putSaved(answered(NOT_LOADED, nodes), saves, "every").rows)).toEqual(["new", "Opening"]);
    // The same when they were saved while the rows were fetched.
    expect(keysOf(answered(NOT_LOADED, nodes, saves))).toEqual(["new", "Opening"]);
  });

  it("are below a new row that is saved in a level that is filtered or sorted", () => {
    const made = NodeTable.create([order("b", 9), a, total("Total"), order("shut", 3, "shut")]);
    if (!made.ok) throw new Error(made.problem);
    const isOpen = ({ values }: RowNode) => values.status !== "shut";
    const byTotal = (one: RowNode, other: RowNode) => Number(one.values.total) - Number(other.values.total);
    const filtered = answered(NOT_LOADED, NodeArrangement.arrange(made.table, { isIncluded: isOpen }));
    expect(keysOf(ListedRows.putSaved(filtered, [savedNew], "every").rows)).toEqual(["b", "a", "new", "Total"]);
    const sorted = answered(NOT_LOADED, NodeArrangement.arrange(made.table, { isIncluded: isOpen, compare: byTotal }));
    expect(keysOf(ListedRows.putSaved(sorted, [savedNew], "every").rows)).toEqual(["a", "new", "b", "Total"]);
  });
});

describe("the rows below the level's own", () => {
  const NEW_1 = createDraftKey(1);
  const NEW_2 = createDraftKey(2);
  const ENTRY = createDraftKey(3);
  const EDITING = { status: "editing" } as const;
  const newRow = (rowKey: RowKey, writeId: number, more: Partial<DraftRow> = {}): DraftRow => ({
    rowKey,
    writeId,
    values: NO_VALUES,
    state: EDITING,
    ...more,
  });
  const NO_VALUES = {};
  const pendingRows = (...drafts: DraftRow[]): PendingWrites => ({ ...NOTHING_PENDING, drafts });
  const keysOf = (rows: ListedRows) =>
    ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => RowId.rowKey(id));

  it("are its new rows, in the order they were made, and then its entry row, each of kind draft", () => {
    const created = ListedRows.create(orders, pendingRows(newRow(NEW_1, 1), newRow(NEW_2, 2)), ENTRY);
    const rows = answered(created, [order("7", 10)]);
    expect(keysOf(rows)).toEqual(["7", NEW_1, NEW_2, ENTRY]);
    expect(ListedRows.referencesBetween(ListedRows.sequence(rows), 0, 9).map(({ kind }) => kind)).toEqual([
      "record",
      "draft",
      "draft",
      "draft",
    ]);
    expect(ListedRows.byKey(rows, ENTRY)).toMatchObject({ kind: "draft", id: idOf(ENTRY), values: {} });
    expect(ListedRows.positionOf(rows, idOf(NEW_2))).toBe(2);
    expect(ListedRows.nearestCursorRowId(rows, 1, "down", "cell")).toBe(idOf(NEW_1));
    expect(ListedRows.idsAmong(rows, [idOf(ENTRY), idOf("9"), idOf("7")])).toEqual([idOf("7"), idOf(ENTRY)]);
  });

  it("count as selectable rows, except the entry row, and a group heading does not", () => {
    const heading: RowNode = {
      rowKey: "open",
      levelName: "orders",
      kind: "group-header",
      values: {},
      group: { colId: "status", key: "open", label: "Open", count: 2 },
    };
    const created = ListedRows.create(orders, pendingRows(newRow(NEW_1, 1)), ENTRY);
    const rows = answered(created, [heading, order("7", 10), order("8", 30)]);
    expect(keysOf(rows)).toEqual(["open", "7", "8", NEW_1, ENTRY]);
    const selectableRowIds = ListedRows.selectableRowIdsBetween(rows, 0, ListedRows.count(rows));
    expect(selectableRowIds).toEqual([idOf("7"), idOf("8"), idOf(NEW_1)]);
    expect(ListedRows.selectableRowCount(rows)).toBe(selectableRowIds.length);
  });

  it("are not listed before an answer has loaded the level, and are from the first one, also when it brings no rows", () => {
    const created = ListedRows.create(orders, pendingRows(newRow(NEW_1, 1)), ENTRY);
    expect(ListedRows.count(created)).toBe(0);
    expect(ListedRows.byId(created, idOf(ENTRY))).toBeUndefined();
    const addedBeforeLoad = ListedRows.replacePending(
      created,
      pendingRows(newRow(NEW_1, 1), newRow(NEW_2, 2)),
      new Set([NEW_2]),
    );
    expect(addedBeforeLoad.change).toEqual({ kind: "values", rowIds: [] });
    expect(ListedRows.sequence(addedBeforeLoad.rows)).toBe(ListedRows.sequence(created));
    const made = ListedRows.replaceNodes(addedBeforeLoad.rows, WHOLE_LIST, { nodes: [] }, [], "every", null);
    if (!made.ok) throw made.error;
    expect(made.change).toEqual({ kind: "sequence" });
    expect(keysOf(made.rows)).toEqual([NEW_1, NEW_2, ENTRY]);
  });

  it("change by their order when a new row comes or goes, and by name when one has another value or mark", () => {
    const first = ListedRows.replacePending(loaded, pendingRows(newRow(NEW_1, 1)), new Set([NEW_1]));
    expect(first.change).toEqual({ kind: "sequence" });
    const both = ListedRows.replacePending(
      first.rows,
      pendingRows(newRow(NEW_1, 1), newRow(NEW_2, 2)),
      new Set([NEW_2]),
    ).rows;

    // Data sync makes every new row again when it is asked, also one that did not change.
    const typed = newRow(NEW_2, 2, { values: { total: 5 } });
    const edited = ListedRows.replacePending(both, pendingRows(newRow(NEW_1, 1), typed), new Set([NEW_2]));
    expect(edited.change).toEqual({ kind: "values", rowIds: [idOf(NEW_2)] });
    expect(sourceOf(edited.rows, idOf(NEW_1))).toBe(sourceOf(both, idOf(NEW_1)));
    expect(ListedRows.sequence(edited.rows)).toBe(ListedRows.sequence(both));
    expect(ListedRows.pendingRowAt(edited.rows, idOf(NEW_2))).toBeUndefined();

    const sent = { ...typed, state: SAVING };
    const saving = ListedRows.replacePending(edited.rows, pendingRows(newRow(NEW_1, 1), sent), new Set([NEW_2]));
    expect(saving.change).toEqual({ kind: "values", rowIds: [idOf(NEW_2)] });
    expect(ListedRows.pendingRowAt(saving.rows, idOf(NEW_2))).toEqual({ writeId: 2, state: SAVING });

    const gone = ListedRows.replacePending(saving.rows, NOTHING_PENDING, new Set([NEW_1, NEW_2]));
    expect(gone.change).toEqual({ kind: "sequence" });
    expect(keysOf(gone.rows)).toEqual(["7", "8"]);
  });

  it("have another entry row once a value was typed in the one there was", () => {
    const rows = answered(ListedRows.create(orders, NOTHING_PENDING, NEW_1), [order("7", 10)]);
    expect(ListedRows.entryRowKey(rows)).toBe(NEW_1);

    const typed = pendingRows(newRow(NEW_1, 1, { values: { total: 5 } }));
    const started = ListedRows.replacePending(rows, typed, new Set([NEW_1])).rows;
    expect(keysOf(started)).toEqual(["7", NEW_1]);
    expect(ListedRows.entryRowKey(started)).toBeNull();

    const next = ListedRows.setEntryRowKey(started, ENTRY);
    expect(next.change).toEqual({ kind: "sequence" });
    expect(keysOf(next.rows)).toEqual(["7", NEW_1, ENTRY]);
    expect(ListedRows.byKey(next.rows, NEW_1)?.values).toEqual({ total: 5 });
    expect(ListedRows.setEntryRowKey(next.rows, ENTRY)).toEqual({ rows: next.rows, change: null });
    const replaced = ListedRows.setEntryRowKey(next.rows, NEW_2);
    expect(keysOf(replaced.rows)).toEqual(["7", NEW_1, NEW_2]);
  });
});

describe("a remove that is not saved", () => {
  it("leaves its row where it is, with a mark that says how the remove stands", () => {
    const pendingRemove = (state: PendingRow["state"]): PendingWrites => ({
      ...NOTHING_PENDING,
      removes: new Map([["7", { writeId: 4, state }]]),
    });
    const removing = ListedRows.replacePending(loaded, pendingRemove(SAVING), ROW_7);
    expect(removing.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(totalsOf(removing.rows)).toEqual(totalsOf(loaded));
    expect(ListedRows.pendingRowAt(removing.rows, idOf("7"))).toEqual({ writeId: 4, state: SAVING });
    expect(ListedRows.pendingRowAt(removing.rows, idOf("8"))).toBeUndefined();

    const refusal: CellWriteState = { status: "refused", reason: "in use" };
    const refused = ListedRows.replacePending(removing.rows, pendingRemove(refusal), ROW_7);
    expect(refused.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.pendingRowAt(refused.rows, idOf("7"))?.state).toBe(refusal);
    expect(ListedRows.replacePending(refused.rows, pendingRemove(refusal), ROW_7).change).toEqual({
      kind: "values",
      rowIds: [],
    });
  });
});

describe("a write that is not saved", () => {
  it("is read in the row while it is pending, wherever the row is read, and leaves nothing behind", () => {
    const written = ListedRows.replacePending(loaded, pendingTotals({ 7: 20 }), ROW_7);
    expect(written.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(totalsOf(written.rows)).toEqual([
      ["7", 20],
      ["8", 30],
    ]);
    expect(ListedRows.byId(written.rows, idOf("7"))?.values).toEqual({ total: 20, status: "open" });
    expect(ListedRows.byKey(written.rows, "7")?.values.total).toBe(20);

    const cancelled = ListedRows.replacePending(written.rows, NOTHING_PENDING, ROW_7);
    expect(cancelled.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(sourceOf(cancelled.rows, idOf("7"))).toBe(sourceOf(loaded, idOf("7")));

    // Clearing one of two pending edits on the same row drops only that cell's overlay.
    const twoCells: PendingWrites = {
      ...NOTHING_PENDING,
      cells: new Map([
        [
          "7",
          new Map<string, { writeId: number; value: unknown; state: CellWriteState }>([
            ["total", { writeId: 0, value: 20, state: SAVING }],
            ["status", { writeId: 1, value: "closed", state: SAVING }],
          ]),
        ],
      ]),
    };
    const bothEdited = ListedRows.replacePending(loaded, twoCells, ROW_7).rows;
    expect(ListedRows.byId(bothEdited, idOf("7"))?.values).toEqual({ total: 20, status: "closed" });
    const oneCleared = ListedRows.replacePending(bothEdited, pendingTotals({ 7: 20 }), ROW_7);
    expect(ListedRows.byId(oneCleared.rows, idOf("7"))?.values).toEqual({ total: 20, status: "open" });
  });

  it("is told apart by where it stands, and a row whose values are the same stays the same object", () => {
    const written = ListedRows.replacePending(loaded, pendingTotals({ 7: 20 }), ROW_7).rows;
    expect(ListedRows.pendingCellAt(written, idOf("7"), "total")).toEqual({ writeId: 0, value: 20, state: SAVING });
    expect(ListedRows.pendingCellAt(written, idOf("7"), "status")).toBeUndefined();
    expect(ListedRows.pendingCellAt(written, idOf("8"), "total")).toBeUndefined();

    const refusal: CellWriteState = { status: "refused", reason: "too low" };
    const refused = ListedRows.replacePending(written, pendingTotals({ 7: 20 }, refusal), ROW_7);
    expect(refused.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.pendingCellAt(refused.rows, idOf("7"), "total")?.state).toBe(refusal);
    expect(sourceOf(refused.rows, idOf("7"))).toBe(sourceOf(written, idOf("7")));
  });

  it("stays over the rows of the next answer, and adds none for a row that went", () => {
    const written = ListedRows.replacePending(loaded, pendingTotals({ 7: 20 }), ROW_7).rows;
    expect(totalsOf(answered(written, [order("8", 31), order("7", 11)]))).toEqual([
      ["8", 31],
      ["7", 20],
    ]);
    const gone = answered(written, [order("8", 30)]);
    expect(totalsOf(gone)).toEqual([["8", 30]]);
    expect(ListedRows.byId(gone, idOf("7"))).toBeUndefined();
    expect(totalsOf(answered(gone, [order("7", 11)]))).toEqual([["7", 20]]);
  });

  it("stays over an answer that changes more rows than a change names", () => {
    const createOrders = (status: string) => Array.from({ length: 65 }, (_, index) => order(`${index}`, index, status));
    const loadedRows = answered(NOT_LOADED, createOrders("open"));
    const written = ListedRows.replacePending(loadedRows, pendingTotals({ 7: 20 }), ROW_7).rows;

    const answer = ListedRows.replaceNodes(written, WHOLE_LIST, { nodes: createOrders("closed") }, [], "every", null);
    if (!answer.ok) throw answer.error;

    expect(answer.change).toEqual({ kind: "values", rowIds: "all" });
    expect(ListedRows.sequence(answer.rows)).toBe(ListedRows.sequence(written));
    expect(ListedRows.byId(answer.rows, idOf("7"))?.values).toEqual({ total: 20, status: "closed" });
  });

  it("waits for the rows of a level that has none yet", () => {
    const written = ListedRows.create(orders, pendingTotals({ 7: 20 }));
    expect(ListedRows.isLoaded(written)).toBe(false);
    expect(totalsOf(answered(written, [order("7", 10)]))).toEqual([["7", 20]]);
  });
});
