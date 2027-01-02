import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import { Cursor } from "../cursor";
import { layOutByGroups, layOutByParentKey } from "../data-source";
import { DataSync } from "../data-sync";
import { ListedRows } from "../listed-rows";
import type { GridStructure } from "../open-levels";
import { LevelPath, RowId, type CommitResult, type LevelRow, type RowKey, type RowNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridRefusal,
  type GridState,
  type GridTransition,
} from "./index";

// Orders under one another in one level, each with lines in a level of their own. An order's number has the expansion
// control and can be edited, as the name of an account can. Every cell of a closed order is locked.
const edit = {
  startsOn: ["enter", "type", "doubleClick", "tab"] as const,
  canEdit: (row: LevelRow) => row.values.status !== "closed",
};
const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: {
      columns: [
        { id: "number", edit, hasExpansionControl: true },
        { id: "status", edit },
        { id: "note", edit },
      ],
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
    },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const id = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);
const linesOf = (rowKey: RowKey) => LevelPath.child(orders, rowKey, "lines");
const lineOf = (rowKey: RowKey, line: RowKey) => RowId.createForEntity(linesOf(rowKey), line);
const row = (rowKey: RowKey, depth: number, part: Partial<RowNode> = {}): RowNode => ({
  rowKey,
  levelName: "orders",
  depth,
  values: { number: rowKey, status: "", note: "" },
  ...part,
});
const lineNodes: readonly RowNode[] = [{ rowKey: "bean", levelName: "lines", values: { sku: "bean" } }];

/**
 *   pending       shipped
 *     1             3
 *     2             4
 */
const [pending, one, two, shipped, three, four] = [
  row("pending", 0),
  row("1", 1),
  row("2", 1),
  row("shipped", 0),
  row("3", 1),
  row("4", 1),
];
const ALL = [pending, one, two, shipped, three, four];

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput): GridTransition {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });
/** The state after `commands`, none of which may be refused. */
const run = (state: GridState, ...commands: readonly GridCommand[]): GridState =>
  commands.reduce((before, command) => {
    const made = send(before, command);
    expect(made.reply).toMatchObject({ ok: true });
    return made.state;
  }, state);
const refusalOf = (state: GridState, command: GridCommand): GridRefusal["why"] | undefined => {
  const { reply } = send(state, command);
  return reply.ok ? undefined : reply.refusal.why;
};

const fetchesOut = (state: GridState): readonly LevelPath[] => {
  const paths: LevelPath[] = [];
  state.effects.forEach((effect) => void (effect.kind === "fetch" && paths.push(effect.path)));
  return paths;
};
function answerFetch(state: GridState, path: LevelPath, nodes: readonly RowNode[]): GridState {
  const tickets: string[] = [];
  state.effects.forEach((effect, ticket) => {
    if (effect.kind === "fetch" && effect.path === path) tickets.push(ticket);
  });
  expect(tickets).toHaveLength(1);
  return step(state, { kind: "result", ticket: tickets[0], result: { kind: "rowsFetched", nodes } }).state;
}
/** The rows of the orders are read again, and are `nodes`. */
const refetch = (state: GridState, nodes: readonly RowNode[]) =>
  answerFetch(run(state, { do: "refetchWhenShown", path: orders }), orders, nodes);
const commitsOut = (state: GridState) => {
  const found: { readonly ticket: string; readonly operations: readonly unknown[] }[] = [];
  state.effects.forEach((effect, ticket) => {
    if (effect.kind === "commit") found.push({ ticket, operations: effect.operations });
  });
  return found;
};
const answerCommit = (state: GridState, result: CommitResult) =>
  step(state, {
    kind: "result",
    ticket: commitsOut(state)[0].ticket,
    result: { kind: "commitAnswered", results: [result] },
  }).state;

/** What a key does with the cursor where it is, and whether the grid takes it. */
const press = (state: GridState, key: string) => {
  const { state: after, reply } = send(state, keyCommand(key));
  return { after, isConsumed: reply.ok && reply.isConsumed };
};

const setRow = (rowKey: RowKey, isExpanded: boolean): GridCommand => ({
  do: "setRowExpanded",
  rowId: id(rowKey),
  isExpanded,
});
const setDetails = (rowKey: RowKey, isExpanded: boolean): GridCommand => ({
  do: "setDetailsExpanded",
  rowId: id(rowKey),
  isExpanded,
});
const cursorTo = (rowId: RowId, colId?: string): GridCommand => ({ do: "moveCursor", to: { rowId, colId } });
const cursorIn = (state: GridState) => Cursor.locationOf(state.cursor);
const rowsIn = (state: GridState) => state.rowsByLevel.get(orders)!;
/** The keys of the listed orders, with "new" for a new row and nothing for the entry row, which is the last, as no level here ends in a total. */
const listed = (state: GridState) =>
  ListedRows.between(rowsIn(state), 0, ListedRows.count(rowsIn(state)) - 1).map(({ id, kind }) =>
    kind === "draft" ? "new" : RowId.rowKey(id),
  );
const viewOf = (state: GridState, rowKey: RowKey) => select(state, topics.row(id(rowKey)))!;
/** An editor open on `colId` of `rowKey`, holding `value`. */
function typeIn(state: GridState, rowKey: RowKey, colId: string, value: string): GridState {
  const opened = run(state, { do: "openEdit", at: { rowId: id(rowKey), colId }, start: { kind: "enter" } });
  const { editId } = Cursor.editOf(opened.cursor)!.opened;
  return run(opened, { do: "reportEditValue", editId, report: { kind: "value", value } });
}

const created = createGridState(structure, false, { writableLevelNames: ["orders"] });
const loaded = answerFetch(created, orders, ALL);
/** Order 3's lines are open and loaded. */
const withLinesOf3 = answerFetch(run(loaded, setDetails("3", true)), linesOf("3"), lineNodes);

describe("rows under a row", () => {
  it("are hidden when it collapses and come back as they were, with their lines, and nothing is fetched", () => {
    const collapsed = run(withLinesOf3, setRow("shipped", false));
    expect(listed(collapsed)).toEqual(["pending", "1", "2", "shipped"]);
    expect(fetchesOut(collapsed)).toEqual([]);
    const expanded = run(collapsed, setRow("shipped", true));
    expect(listed(expanded)).toEqual(["pending", "1", "2", "shipped", "3", "4"]);
    expect(fetchesOut(expanded)).toEqual([]);
    for (const { rowKey } of ALL) expect(viewOf(expanded, rowKey).source).toBe(viewOf(withLinesOf3, rowKey).source);
    expect(viewOf(expanded, "3").detailPaths).toEqual([linesOf("3")]);
    expect(expanded.rowsByLevel.get(linesOf("3"))).toBe(withLinesOf3.rowsByLevel.get(linesOf("3")));
  });

  it("are said of a row in its view, with its depth, and whether they are listed", () => {
    const facts = (state: GridState, rowKey: RowKey) => {
      const { depth, canExpandRow, isRowExpanded } = viewOf(state, rowKey);
      return { depth, canExpandRow, isRowExpanded };
    };
    expect(facts(loaded, "shipped")).toEqual({ depth: 0, canExpandRow: true, isRowExpanded: true });
    expect(facts(loaded, "3")).toEqual({ depth: 1, canExpandRow: false, isRowExpanded: false });
    const collapsed = run(loaded, setRow("shipped", false));
    expect(facts(collapsed, "shipped")).toEqual({ depth: 0, canExpandRow: true, isRowExpanded: false });
  });

  it("start hidden when the grid or their own level says so, and all are listed or hidden at once without touching the lines", () => {
    const { orders: ofOrders, lines } = structure.levels;
    const ownStart = { ...ofOrders, options: { ...ofOrders.options, areRowsExpandedByDefault: false } };
    const startOfLevel = createGridState({ ...structure, levels: { orders: ownStart, lines } }, false, {
      writableLevelNames: ["orders"],
    });
    expect(listed(answerFetch(startOfLevel, orders, ALL))).toEqual(["pending", "shipped"]);

    const start = createGridState(structure, false, { writableLevelNames: ["orders"] }, false);
    const collapsed = answerFetch(start, orders, ALL);
    expect(listed(collapsed)).toEqual(["pending", "shipped"]);
    const setAll = (path: LevelPath | null, areExpanded: boolean) =>
      ({ do: "setAllRowsExpanded", path, areExpanded }) as const;
    for (const path of [orders, null]) {
      const expanded = run(collapsed, setAll(path, true));
      expect(listed(expanded)).toEqual(["pending", "1", "2", "shipped", "3", "4"]);
      expect(expanded.detailsExpansion).toBe(collapsed.detailsExpansion);
      expect(listed(run(expanded, setAll(path, false)))).toEqual(["pending", "shipped"]);
    }
    expect(viewOf(run(withLinesOf3, setAll(null, false)), "3").isDetailsExpanded).toBe(true);
  });

  it("are listed again when an answer changes nothing but how far in they stand", () => {
    const collapsed = run(loaded, setRow("shipped", false));
    const moved = refetch(collapsed, [pending, one, two, shipped, { ...three, depth: 0 }, four]);
    expect(listed(moved)).toEqual(["pending", "1", "2", "shipped", "3", "4"]);
    expect(viewOf(moved, "shipped").canExpandRow).toBe(false);
    expect(viewOf(moved, "3").canExpandRow).toBe(true);
  });

  it("stay under a summary, which is a row above them and hides none", () => {
    const start = createGridState(structure, false, { writableLevelNames: ["orders"] }, false);
    const state = answerFetch(start, orders, [row("total", 0, { kind: "summary" }), one, two]);
    expect(listed(state)).toEqual(["total", "1", "2"]);
    expect(
      refusalOf(state, { do: "setRowExpanded", rowId: RowId.create(orders, "summary", "total"), isExpanded: false }),
    ).toBe("notExpandable");
  });

  it("cannot be of a depth that is not a whole number from 0: the fetch has failed, and the rows there were stay", () => {
    for (const depth of [-1, 1.5, "1", null]) {
      const state = refetch(loaded, [pending, { ...one, depth: depth as number }]);
      expect(select(state, topics.level(orders))!.error?.message).toContain("depth must be a whole number from 0");
      expect(listed(state)).toEqual(["pending", "1", "2", "shipped", "3", "4"]);
    }
  });
});

describe("rows that a search returns only because a row under them matched", () => {
  const [pendingAboveMatch, shippedAboveMatch] = [pending, shipped].map((node) => ({
    ...node,
    isListedOnlyForSearchResultDescendant: true,
  }));
  /** The user searches the orders for `text`, and the data source returns `nodes`. */
  const search = (state: GridState, text: string, nodes: readonly RowNode[]) =>
    answerFetch(
      run(state, { do: "setQuery", path: orders, query: { filter: { conditions: [], search: text } } }),
      orders,
      nodes,
    );
  const collapsed = run(loaded, setRow("pending", false), setRow("shipped", false));

  it("are expanded, so that the match is listed", () => {
    const found = search(collapsed, "2", [pendingAboveMatch, two]);
    expect(listed(found)).toEqual(["pending", "2"]);
  });

  it("stay collapsed when the user collapses one and the same search is fetched again", () => {
    const found = run(search(collapsed, "2", [pendingAboveMatch, two]), setRow("pending", false));
    expect(listed(refetch(found, [{ ...pendingAboveMatch }, one, two]))).toEqual(["pending"]);
  });

  it("are expanded again by another search, though the user collapsed one in the search before", () => {
    const found = run(search(collapsed, "2", [pendingAboveMatch, two]), setRow("pending", false));
    expect(listed(search(found, "1", [pendingAboveMatch, one]))).toEqual(["pending", "1"]);
  });

  it("are the only ones expanded: a row that matched itself stays collapsed", () => {
    const found = search(collapsed, "e", [pending, one, shippedAboveMatch, three]);
    expect(listed(found)).toEqual(["pending", "shipped", "3"]);
  });

  it("are expanded at the first answer of a grid that starts collapsed, and the lines of the match are fetched", () => {
    const start = run(createGridState(structure, false, { writableLevelNames: ["orders"] }, false), {
      do: "setAllDetailsExpanded",
      path: orders,
      areExpanded: true,
    });
    const found = answerFetch(start, orders, [pendingAboveMatch, two]);
    expect(listed(found)).toEqual(["pending", "2"]);
    expect(fetchesOut(found)).toContain(linesOf("2"));
  });
});

describe("a command that names a row", () => {
  const collapsed = run(loaded, setRow("shipped", false));

  it("reaches a hidden one, which can be written, expanded and removed, but not hold the cursor", () => {
    const cells = [{ rowKey: "3", colId: "note", value: "late" }];
    const written = run(collapsed, { do: "writeCells", path: orders, cells });
    expect(viewOf(written, "3").source.values.note).toBe("late");
    expect(viewOf(run(collapsed, setDetails("3", true)), "3").isDetailsExpanded).toBe(true);
    // Its lines are fetched once it is listed.
    expect(fetchesOut(run(collapsed, setDetails("3", true)))).toEqual([]);
    expect(fetchesOut(run(collapsed, setDetails("3", true), setRow("shipped", true)))).toEqual([linesOf("3")]);
    expect(refusalOf(collapsed, cursorTo(id("3"), "note"))).toBe("rowHidden");
    expect(refusalOf(collapsed, { do: "press", rowId: id("3"), colId: "note", isDouble: false })).toBe("rowHidden");
    expect(refusalOf(run(withLinesOf3, setRow("shipped", false)), cursorTo(lineOf("3", "bean"), "sku"))).toBe(
      "levelHidden",
    );
  });

  it("is refused `setRowExpanded` for a row that is not there or that no row is under", () => {
    expect(refusalOf(loaded, setRow("9", false))).toBe("noSuchRow");
    expect(refusalOf(loaded, setRow("1", false))).toBe("notExpandable");
    const elsewhere = RowId.createForEntity(linesOf("9"), "bean");
    expect(refusalOf(loaded, { do: "setRowExpanded", rowId: elsewhere, isExpanded: false })).toBe("noSuchLevel");
  });
});

describe("the cursor, when a row above its own collapses", () => {
  // Pending holds 1, and 1 holds 2.
  const deep = refetch(loaded, [pending, one, { ...two, depth: 2 }, shipped, three, four]);

  it("goes to that row from two levels in, in its column, and what was typed is saved", () => {
    const typing = typeIn(deep, "2", "note", "call first");
    const collapsed = run(typing, setRow("pending", false));
    expect(cursorIn(collapsed)).toEqual({ at: "cell", rowId: id("pending"), colId: "note" });
    expect(Cursor.editOf(collapsed.cursor)).toBeNull();
    expect(commitsOut(collapsed)[0].operations).toMatchObject([{ rowKey: "2", colId: "note", value: "call first" }]);
    expect(viewOf(collapsed, "2").source.values.note).toBe("call first");
  });

  it("goes to the outermost one when every row collapses at once", () => {
    const collapsedAll = run(deep, cursorTo(id("2"), "note"), {
      do: "setAllRowsExpanded",
      path: orders,
      areExpanded: false,
    });
    expect(cursorIn(collapsedAll)).toEqual({ at: "cell", rowId: id("pending"), colId: "note" });
  });

  it("goes to that row from the lines of one that it hides, and stays where it is when it is hidden by none", () => {
    const inLines = run(withLinesOf3, cursorTo(lineOf("3", "bean"), "sku"));
    expect(cursorIn(run(inLines, setRow("shipped", false)))).toMatchObject({ rowId: id("shipped") });
    expect(cursorIn(run(inLines, setRow("pending", false)))).toEqual(cursorIn(inLines));
    const collapsedAll = run(inLines, { do: "setAllRowsExpanded", path: null, areExpanded: false });
    expect(cursorIn(collapsedAll)).toMatchObject({ rowId: id("shipped") });
  });

  it("stays on a new row, which is not sent, since a new row is under none", () => {
    const added = send(loaded, { do: "addDraft", path: orders, values: { number: "5" } });
    const newRowId = added.reply.ok ? added.reply.rowId! : id("");
    const cells = [{ rowKey: RowId.rowKey(newRowId), colId: "note", value: "touched" }];
    const touched = run(added.state, { do: "writeCells", path: orders, cells }, cursorTo(newRowId, "note"));
    const collapsed = run(touched, setRow("shipped", false));
    expect(cursorIn(collapsed)).toEqual(cursorIn(touched));
    expect(commitsOut(collapsed)).toEqual([]);
    expect(DataSync.pendingAt(collapsed.sync, orders)).toEqual(DataSync.pendingAt(touched.sync, orders));
    expect(listed(collapsed)).toEqual(["pending", "1", "2", "shipped", "new"]);
  });
});

describe("the cursor, when an answer moves rows", () => {
  const collapsed = run(withLinesOf3, setRow("shipped", false));

  it("stays on its row with the open edit and its text, and the row that would hide it is expanded", () => {
    const typing = typeIn(collapsed, "1", "note", "fragile");
    const moved = refetch(typing, [pending, two, shipped, one, three, four]);
    expect(listed(moved)).toEqual(["pending", "2", "shipped", "1", "3", "4"]);
    expect(cursorIn(moved)).toEqual({ at: "cell", rowId: id("1"), colId: "note" });
    expect(Cursor.editOf(moved.cursor)).toBe(Cursor.editOf(typing.cursor));
    expect(viewOf(moved, "shipped").isRowExpanded).toBe(true);
  });

  it("stays on a line of a row that moved under a collapsed one, which is expanded", () => {
    const withLinesOf1 = answerFetch(run(collapsed, setDetails("1", true)), linesOf("1"), lineNodes);
    const inLines = run(withLinesOf1, cursorTo(lineOf("1", "bean"), "sku"));
    const moved = refetch(inLines, [pending, two, shipped, three, one, four]);
    expect(cursorIn(moved)).toEqual(cursorIn(inLines));
    expect(listed(moved)).toEqual(["pending", "2", "shipped", "3", "1", "4"]);
  });

  it("goes to the row that hides the next one, when its own is gone, and nothing is expanded", () => {
    // Shipped cannot be edited, so the cursor goes with it. After 2 comes 3, which is hidden now and goes under Pending, also collapsed.
    const closed = { ...shipped, values: { ...shipped.values, status: "closed" } };
    const locked = refetch(collapsed, [pending, one, two, closed, three, four]);
    const onShipped = run(locked, cursorTo(id("shipped"), "status"));
    const pendingCollapsed = run(onShipped, setRow("pending", false));
    const moved = refetch(pendingCollapsed, [pending, one, two, three, four]);
    expect(cursorIn(moved)).toEqual({ at: "cell", rowId: id("pending"), colId: "status" });
    expect(listed(moved)).toEqual(["pending"]);
    // Where it is not hidden, the cursor goes to it: a collapsed row that goes is followed by its own first row.
    expect(cursorIn(refetch(onShipped, [pending, one, two, three, four]))).toMatchObject({ rowId: id("3") });
  });

  it("stays on its row when the answer leaves it out, in its place in its group, and at the top when the group went too", () => {
    const depthsIn = (state: GridState) => listed(state).map((rowKey) => [rowKey, viewOf(state, rowKey).depth]);
    const typing = typeIn(loaded, "4", "note", "fragile");
    const withGroup = refetch(typing, [pending, one, two, shipped, three]);
    expect(listed(withGroup)).toEqual(["pending", "1", "2", "shipped", "3", "4"]);
    expect(viewOf(withGroup, "4").depth).toBe(1);
    // Under Pending it would seem to be a pending order.
    const withoutGroup = refetch(typing, [pending, one]);
    expect(depthsIn(withoutGroup)).toEqual([
      ["pending", 0],
      ["1", 1],
      ["4", 0],
    ]);
    expect(Cursor.editOf(withoutGroup.cursor)).toBe(Cursor.editOf(typing.cursor));
  });

  it("stays on its row under its own parent when a filter leaves it out, and no collapsed row is expanded for it", () => {
    // c is under X, which is under A. Without X the source puts c at the top, after E, which D hides.
    const accounts = [
      ["A", null],
      ["D", null],
      ["E", "D"],
      ["X", "A"],
      ["c", "X"],
      ["B", "A"],
    ].map(([rowKey, parent]) => row(rowKey!, 0, { values: { number: rowKey, note: "", parent } }));
    const laidOut = (nodes: readonly RowNode[]) => layOutByParentKey(nodes, "parent");
    const depthsIn = (state: GridState) => listed(state).map((rowKey) => rowKey + viewOf(state, rowKey).depth);

    const before = run(answerFetch(created, orders, laidOut(accounts)), setRow("D", false), cursorTo(id("X"), "note"));
    expect(depthsIn(before)).toEqual(["A0", "X1", "c2", "B1", "D0"]);
    const leftOut = refetch(before, laidOut(accounts.filter(({ rowKey }) => rowKey !== "X")));
    expect(depthsIn(leftOut)).toEqual(["A0", "X1", "B1", "D0", "c0"]);
    expect(viewOf(leftOut, "D").isRowExpanded).toBe(false);
    expect(depthsIn(run(leftOut, cursorTo(id("B"), "note")))).toEqual(["A0", "B1", "D0", "c0"]);
  });

  it("stays on a row that others are under, and they are under the row above it once the cursor leaves", () => {
    const deep = refetch(loaded, [pending, one, { ...two, depth: 2 }, shipped, three, four]);
    const leftOut = refetch(run(deep, cursorTo(id("1"), "note")), [
      pending,
      { ...two, depth: 2 },
      shipped,
      three,
      four,
    ]);
    expect(listed(leftOut)).toEqual(["pending", "1", "2", "shipped", "3", "4"]);
    expect(viewOf(leftOut, "1").canExpandRow).toBe(true);
    expect(listed(run(leftOut, cursorTo(id("2"), "note")))).toEqual(["pending", "2", "shipped", "3", "4"]);
  });
});

describe("lines that were reported changed while they were hidden", () => {
  const stale = run(withLinesOf3, setRow("shipped", false), { do: "refetchWhenShown", path: linesOf("3") });

  it("are not fetched until an answer moves their row to where it is listed", () => {
    expect(fetchesOut(stale)).toEqual([]);
    const moved = refetch(stale, [pending, one, two, three, shipped, four]);
    expect(listed(moved)).toEqual(["pending", "1", "2", "3", "shipped"]);
    expect(fetchesOut(moved)).toEqual([linesOf("3")]);
  });

  it("are fetched when an answer expands what hid them, because the cursor's row went there", () => {
    const moved = refetch(run(stale, cursorTo(id("1"), "note")), [pending, two, shipped, one, three, four]);
    expect(fetchesOut(moved)).toEqual([linesOf("3")]);
  });

  it("are fetched when their row is listed again", () => {
    expect(fetchesOut(run(stale, setRow("shipped", true)))).toEqual([linesOf("3")]);
  });
});

describe("a row that is saved or removed", () => {
  it("stands below the level's rows and at the top when it is new, whatever depth it has, until an answer places it", () => {
    const collapsed = run(loaded, setRow("shipped", false));
    const added = send(collapsed, { do: "addDraft", path: orders, values: { number: "5" } });
    const rowKey = added.reply.ok ? RowId.rowKey(added.reply.rowId!) : "";
    const five = row("5", 1);
    const submitted = run(added.state, cursorTo(id("1"), "note"), { do: "submitDraft", path: orders, rowKey });
    const saved = answerCommit(submitted, { kind: "saved", value: { node: five } });
    expect(listed(saved)).toEqual(["pending", "1", "2", "shipped", "5"]);
    expect(viewOf(saved, "5").depth).toBe(0);
    expect(listed(refetch(saved, [...ALL, five]))).toEqual(["pending", "1", "2", "shipped"]);
  });

  it("lists its group again when it was read there before its save was answered, with the cursor on it, and stale lines there are fetched", () => {
    const stale = run(withLinesOf3, setRow("shipped", false), { do: "refetchWhenShown", path: linesOf("3") });
    const added = send(stale, { do: "addDraft", path: orders, values: { number: "5" } });
    const newRowId = added.reply.ok ? added.reply.rowId! : id("");
    const submitted = run(added.state, cursorTo(newRowId, "note"), {
      do: "submitDraft",
      path: orders,
      rowKey: RowId.rowKey(newRowId),
    });
    const five = row("5", 1);
    const read = refetch(submitted, [...ALL, five]);
    expect(listed(read)).toEqual(["pending", "1", "2", "shipped", "new"]);
    const saved = answerCommit(read, { kind: "saved", value: { node: five } });
    expect(listed(saved)).toEqual(["pending", "1", "2", "shipped", "3", "4", "5"]);
    expect(cursorIn(saved)).toEqual({ at: "cell", rowId: id("5"), colId: "note" });
    expect(fetchesOut(saved)).toEqual([linesOf("3")]);
  });

  it("goes alone when it is a parent, and the lines of a row that it hid are fetched if they are stale", () => {
    const stale = run(withLinesOf3, setRow("shipped", false), { do: "refetchWhenShown", path: linesOf("3") });
    const removing = run(stale, { do: "removeRows", path: orders, rowKeys: ["shipped"] });
    expect(listed(removing)).toEqual(["pending", "1", "2", "shipped"]);
    const removed = answerCommit(removing, { kind: "saved" });
    // They are the deeper rows that follow Pending now.
    expect(listed(removed)).toEqual(["pending", "1", "2", "3", "4"]);
    expect(fetchesOut(removed)).toEqual([linesOf("3")]);
  });
});

describe("the rows under a parent that is being removed", () => {
  it("can be edited meanwhile, and keep what was typed when the parent goes", () => {
    const removing = run(loaded, { do: "removeRows", path: orders, rowKeys: ["shipped"] });
    expect(listed(removing)).toEqual(listed(loaded));
    const typing = typeIn(removing, "3", "note", "call first");
    const removed = answerCommit(run(typing, cursorTo(id("4"), "note")), {
      kind: "saved",
    });
    expect(listed(removed)).toEqual(["pending", "1", "2", "3", "4"]);
    expect(select(removed, topics.cell(id("3"), "note"))).toMatchObject({ value: "call first", isEditable: true });
    expect(commitsOut(removed)[0].operations).toMatchObject([{ rowKey: "3", colId: "note", value: "call first" }]);
  });
});

describe("a row that the user collapsed or expanded by hand, when it goes and comes back", () => {
  // Regions with orders under them: a heading over order 3, which has order 4 under it.
  const inRegions: GridStructure = {
    rootLevelName: "regions",
    levels: { ...structure.levels, regions: { columns: [{ id: "name" }], childLevels: ["orders"] } },
  };
  const regions = LevelPath.root("regions");
  const north: RowNode = { rowKey: "north", levelName: "regions", values: { name: "North" } };
  const south: RowNode = { rowKey: "south", levelName: "regions", values: { name: "South" } };
  const ordersOfNorth = LevelPath.child(regions, "north", "orders");
  const shippedHeading: RowNode = {
    ...row("Shipped", 0),
    kind: "group-header",
    group: { colId: "status", key: "Shipped", label: "Shipped", count: 2 },
  };
  const headingId = RowId.create(ordersOfNorth, "group", "Shipped");
  const order3 = RowId.createForEntity(ordersOfNorth, "3");
  const NORTH_ORDERS = [shippedHeading, row("3", 1), row("4", 2)];

  const readAgain = (state: GridState, path: LevelPath, nodes: readonly RowNode[]) =>
    answerFetch(run(state, { do: "refetchWhenShown", path }), path, nodes);
  const regionsLoaded = answerFetch(createGridState(inRegions, false, { writableLevelNames: [] }), regions, [
    north,
    south,
  ]);
  const northLoaded = answerFetch(
    run(regionsLoaded, {
      do: "setDetailsExpanded",
      rowId: RowId.createForEntity(regions, "north"),
      isExpanded: true,
    }),
    ordersOfNorth,
    NORTH_ORDERS,
  );

  it.each([
    ["a heading that was collapsed", headingId, { do: "setRowExpanded", rowId: headingId, isExpanded: false }],
    ["a parent that was collapsed", order3, { do: "setRowExpanded", rowId: order3, isExpanded: false }],
    ["an order whose lines were opened", order3, { do: "setDetailsExpanded", rowId: order3, isExpanded: true }],
  ] as const)("is as it was left: %s", (_, rowId, command) => {
    const expansionIn = (state: GridState) => {
      const { isRowExpanded, isDetailsExpanded } = select(state, topics.row(rowId))!;
      return { isRowExpanded, isDetailsExpanded };
    };
    const set = run(northLoaded, command);
    expect(expansionIn(set)).not.toEqual(expansionIn(northLoaded));

    const rowLeft = readAgain(set, ordersOfNorth, [row("9", 0)]);
    expect(select(rowLeft, topics.row(rowId))).toBeUndefined();
    expect(expansionIn(readAgain(rowLeft, ordersOfNorth, NORTH_ORDERS))).toEqual(expansionIn(set));

    const levelEnded = readAgain(set, regions, [south]);
    expect(levelEnded.rowsByLevel.has(ordersOfNorth)).toBe(false);
    const back = answerFetch(readAgain(levelEnded, regions, [north, south]), ordersOfNorth, NORTH_ORDERS);
    expect(expansionIn(back)).toEqual(expansionIn(set));
  });
});

describe("the keys of the expansion control", () => {
  it("expand the rows under a row, and the lines of one that no row is under", () => {
    const onShipped = run(loaded, cursorTo(id("shipped"), "number"));
    const collapsed = press(onShipped, " ");
    expect(collapsed.isConsumed).toBe(true);
    expect(listed(collapsed.after)).toEqual(["pending", "1", "2", "shipped"]);
    expect(viewOf(collapsed.after, "shipped").isDetailsExpanded).toBe(false);
    expect(listed(press(collapsed.after, " ").after)).toEqual(listed(loaded));

    const onThree = press(run(loaded, cursorTo(id("3"), "number")), " ");
    expect(viewOf(onThree.after, "3").isDetailsExpanded).toBe(true);
  });

  it("are Right and Left for a cursor on the whole row", () => {
    const onShipped = run(loaded, cursorTo(id("shipped")));
    const collapsed = press(onShipped, "ArrowLeft").after;
    expect(listed(collapsed)).toEqual(["pending", "1", "2", "shipped"]);
    expect(listed(press(collapsed, "ArrowRight").after)).toEqual(listed(loaded));
  });

  it("leave the editor of a name closed: Space on a row with nothing to expand is taken and does nothing", () => {
    // With no lines in the schema, order 1 has nothing to expand.
    const { orders: level } = structure.levels;
    const onlyOrders: GridStructure = { rootLevelName: "orders", levels: { orders: { ...level, childLevels: [] } } };
    const start = createGridState(onlyOrders, false, { writableLevelNames: ["orders"] });
    const onLeaf = run(answerFetch(start, orders, ALL), cursorTo(id("1"), "number"));
    expect(press(onLeaf, " ")).toEqual({ after: onLeaf, isConsumed: true });
    expect(Cursor.editOf(press(onLeaf, "Enter").after.cursor)).not.toBeNull();
    // In another column Space is typed.
    expect(Cursor.editOf(press(run(onLeaf, cursorTo(id("1"), "note")), " ").after.cursor)).not.toBeNull();
  });
});

describe("headings", () => {
  const order = (rowKey: RowKey, status: string, customer: string, note = "") =>
    row(rowKey, 0, { values: { number: rowKey, status, customer, note } });
  const flat = [
    order("1", "Pending", "Acme"),
    order("2", "Pending", "Contoso"),
    order("3", "Shipped", "Acme"),
    order("4", "Shipped", "Contoso"),
  ];
  const grouped = (nodes: readonly RowNode[], ...colIds: readonly string[]) =>
    layOutByGroups(
      nodes,
      colIds.map((id) => ({ id, compare: (a, b) => String(a).localeCompare(String(b)) })),
    );
  const heading = (...keys: readonly string[]) => RowId.create(orders, "group", JSON.stringify(keys));
  const setHeading = (rowId: RowId, isExpanded: boolean): GridCommand => ({ do: "setRowExpanded", rowId, isExpanded });
  const setAll = (areExpanded: boolean): GridCommand => ({ do: "setAllRowsExpanded", path: orders, areExpanded });

  const byStatus = answerFetch(created, orders, grouped(flat, "status"));
  const withLines = answerFetch(run(byStatus, setDetails("3", true)), linesOf("3"), lineNodes);
  const [PENDING, SHIPPED, ACME, CONTOSO] = ["Pending", "Shipped", "Acme", "Contoso"].map((key) => `["${key}"]`);

  describe.each([
    ["expanded", true],
    ["collapsed", false],
  ])("with Shipped %s, when a status is set to it and Tab goes on to the note", (_, isExpanded) => {
    const start = run(byStatus, setHeading(heading("Shipped"), isExpanded));
    const report = (state: GridState, value: string) =>
      run(state, {
        do: "reportEditValue",
        editId: Cursor.editOf(state.cursor)!.opened.editId,
        report: { kind: "value", value },
      });
    const tab = (state: GridState) => run(state, keyCommand("Tab", { pressedOn: "editor" }));
    const shippedOrder = order("1", "Shipped", "Acme");
    const savedWhileTyping = answerCommit(report(tab(typeIn(start, "1", "status", "Shipped")), "1Z9"), {
      kind: "saved",
      value: { values: shippedOrder.values },
    });

    it("keeps all of the note, typed while the order goes there, on that order", () => {
      let listening = "";
      savedWhileTyping.effects.forEach((effect, ticket) => {
        if (effect.kind === "outsideChanges") listening = ticket;
      });
      const reported = step(savedWhileTyping, {
        kind: "result",
        ticket: listening,
        result: { kind: "rowsChangedOutside", change: { path: orders } },
      }).state;
      const moved = answerFetch(reported, orders, grouped([shippedOrder, ...flat.slice(1)], "status"));
      expect(listed(moved)).toEqual([PENDING, "2", SHIPPED, "1", "3", "4"]);
      expect(cursorIn(moved)).toEqual({ at: "cell", rowId: id("1"), colId: "note" });

      const done = tab(report(moved, "1Z999AA1"));
      expect(commitsOut(done).map(({ operations }) => operations)).toMatchObject([
        [{ kind: "set", rowKey: "1", colId: "note", value: "1Z999AA1" }],
      ]);
    });

    it("leaves the order where it was when the data source does not report the save", () => {
      expect(fetchesOut(savedWhileTyping)).toEqual([]);
      expect(listed(savedWhileTyping)).toEqual(listed(start));
      expect(viewOf(savedWhileTyping, "1").source.values.status).toBe("Shipped");
      const done = tab(report(savedWhileTyping, "1Z999AA1"));
      expect(commitsOut(done)[0].operations).toMatchObject([{ rowKey: "1", colId: "note", value: "1Z999AA1" }]);
    });
  });

  it("take the cursor from the lines of an order in them, and give the lines back with nothing fetched", () => {
    const inLines = run(withLines, cursorTo(lineOf("3", "bean"), "sku"));
    const collapsed = run(inLines, setHeading(heading("Shipped"), false));
    expect(cursorIn(collapsed)).toMatchObject({ rowId: heading("Shipped") });
    const expanded = run(collapsed, setHeading(heading("Shipped"), true));
    expect(viewOf(expanded, "3").detailPaths).toEqual([linesOf("3")]);
    expect(expanded.rowsByLevel.get(linesOf("3"))).toBe(withLines.rowsByLevel.get(linesOf("3")));
    expect(fetchesOut(expanded)).toEqual([]);
  });

  it("can change three times under the cursor, which stays on its order, with the lines there still open", () => {
    let state = run(withLines, cursorTo(id("3"), "note"));
    for (const [colIds, rowKeys] of [
      [["customer"], [ACME, "1", "3", CONTOSO, "2", "4"]],
      [
        ["customer", "status"],
        [ACME, '["Acme","Pending"]', "1", '["Acme","Shipped"]', "3", CONTOSO, '["Contoso","Pending"]', "2"].concat(
          '["Contoso","Shipped"]',
          "4",
        ),
      ],
      [[], ["1", "2", "3", "4"]],
    ] as const) {
      state = refetch(state, grouped(flat, ...colIds));
      expect(listed(state)).toEqual(rowKeys);
      expect(cursorIn(state)).toEqual({ at: "cell", rowId: id("3"), colId: "note" });
      expect(viewOf(state, "3").detailPaths).toEqual([linesOf("3")]);
      expect(fetchesOut(state)).toEqual([]);
    }
  });

  it("give the cursor on one that goes to where its first order is", () => {
    const onShipped = run(byStatus, setAll(false), cursorTo(heading("Shipped"), "status"));
    const byCustomer = refetch(onShipped, grouped(flat, "customer"));
    expect(listed(byCustomer)).toEqual([ACME, CONTOSO]);
    expect(cursorIn(byCustomer)).toEqual({ at: "cell", rowId: heading("Acme"), colId: "status" });
    expect(cursorIn(refetch(onShipped, grouped(flat)))).toEqual({ at: "cell", rowId: id("3"), colId: "status" });
  });

  it("are all expanded at once with no order's lines opened", () => {
    const expanded = run(byStatus, setAll(false), setAll(true));
    expect(listed(expanded)).toEqual(listed(byStatus));
    expect(expanded.rowsByLevel.size).toBe(1);
    expect(fetchesOut(expanded)).toEqual([]);
  });

  it("are toggled by Enter and by Space, on any cell and on the whole row, where an order is not", () => {
    for (const colId of ["number", "note", undefined])
      for (const key of ["Enter", " "]) {
        const collapsed = press(run(byStatus, cursorTo(heading("Shipped"), colId)), key);
        expect(collapsed.isConsumed).toBe(true);
        expect(listed(collapsed.after)).toEqual([PENDING, "1", "2", SHIPPED]);
        expect(listed(press(collapsed.after, key).after)).toEqual(listed(byStatus));
      }
    const onOrder = run(byStatus, cursorTo(id("3")));
    for (const key of ["Enter", " "]) expect(press(onOrder, key)).toEqual({ after: onOrder, isConsumed: false });
  });

  it("have no lines, and cannot be edited, written or removed", () => {
    const rowKey = SHIPPED;
    const refusals = [
      { do: "setDetailsExpanded", rowId: heading("Shipped"), isExpanded: true },
      { do: "openEdit", at: { rowId: heading("Shipped"), colId: "note" }, start: { kind: "enter" } },
      { do: "writeCells", path: orders, cells: [{ rowKey, colId: "note", value: "x" }] },
      { do: "removeRows", path: orders, rowKeys: [rowKey] },
    ] as const;
    expect(refusals.map((command) => refusalOf(byStatus, command))).toEqual([
      "notExpandable",
      "notEditable",
      "notWritable",
      "notWritable",
    ]);
  });

  it("without a label and a count are refused with the whole answer, and the rows there were stay", () => {
    const { group: _, ...bare } = grouped(flat, "status")[0];
    for (const node of [bare, { ...bare, group: { colId: "status", key: "x", label: "x" } as RowNode["group"] }]) {
      const state = refetch(byStatus, [node]);
      expect(select(state, topics.level(orders))!.error?.message).toContain(
        "must have a group with a label and a count",
      );
      expect(listed(state)).toEqual(listed(byStatus));
    }
  });
});
