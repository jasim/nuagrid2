import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { isTopicCovered } from "../../../testing/covers";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import type { GridEffect, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import type { GridStructure } from "../open-levels";
import {
  createInteraction,
  LevelPath,
  RowId,
  type ColId,
  type CommitResult,
  type InteractionOptions,
  type RowKey,
  type RowNode,
} from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "./index";

// Orders with lines and a blank row at the end. A group heading stands above order 1, and a subtotal between orders 3 and 4.
const edit = { startsOn: ["enter", "type", "doubleClick", "tab"] } as const;
const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: {
      columns: [{ id: "status", edit }],
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
    },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const linesOf = (rowKey: RowKey) => LevelPath.child(orders, rowKey, "lines");
const orderId = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);
const lineId = (orderKey: RowKey, rowKey: RowKey) => RowId.createForEntity(linesOf(orderKey), rowKey);
const order = (rowKey: string, depth = 0): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { status: `s${rowKey}` },
  depth,
});
const line = (rowKey: string): RowNode => ({ rowKey, levelName: "lines", values: { sku: rowKey } });
const heading: RowNode = {
  rowKey: "north",
  levelName: "orders",
  values: {},
  kind: "group-header",
  group: { colId: "status", key: "north", label: "North", count: 5 },
};
const subtotal: RowNode = { rowKey: "sub", levelName: "orders", values: { status: "3 orders" }, kind: "summary" };
const headingId = RowId.create(orders, "group", "north");
const subtotalId = RowId.create(orders, "summary", "sub");
const ORDERS = [heading, order("1"), order("2"), order("3"), subtotal, order("4"), order("5")];

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput): GridTransition {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });
/** The state after `commands`, none of which may be refused. */
function run(state: GridState, ...commands: readonly GridCommand[]): GridState {
  return commands.reduce((before, command) => {
    const made = send(before, command);
    expect(made.reply).toMatchObject({ ok: true });
    return made.state;
  }, state);
}
function effectsOut(state: GridState, kind: GridEffect["kind"]) {
  const found: { readonly ticket: Ticket; readonly effect: GridEffect }[] = [];
  state.effects.forEach((effect, ticket) => void (effect.kind === kind && found.push({ ticket, effect })));
  return found;
}
const answerFetch = (state: GridState, nodes: readonly RowNode[], page?: { number: number; isLast: boolean }) =>
  step(state, {
    kind: "result",
    ticket: effectsOut(state, "fetch")[0].ticket,
    result: { kind: "rowsFetched", nodes, ...(page && { page }) },
  }).state;
const refetch = (state: GridState, nodes: readonly RowNode[]) =>
  answerFetch(run(state, { do: "refetchWhenShown", path: orders }), nodes);
const answerCommit = (state: GridState, ...results: readonly CommitResult[]) =>
  step(state, {
    kind: "result",
    ticket: effectsOut(state, "commit")[0].ticket,
    result: { kind: "commitAnswered", results },
  }).state;

const loaded = answerFetch(createGridState(structure, false, { writableLevelNames: ["orders"] }), ORDERS);
/** A grid of `of` that has no rows yet, in which the host chose `interaction`. */
const createInteractive = (interaction: InteractionOptions, of: GridStructure = structure) =>
  createGridState(of, false, { writableLevelNames: ["orders"] }, true, {}, {}, "all", createInteraction(interaction));

const setSelected = (areSelected: boolean, ...rowIds: readonly RowId[]): GridCommand => ({
  do: "setRowsSelected",
  rowIds,
  areSelected,
});
const setAllSelected = (areSelected: boolean): GridCommand => ({ do: "setAllRowsSelected", path: orders, areSelected });
const setExpanded = (rowKey: RowKey, isExpanded: boolean): GridCommand => ({
  do: "setDetailsExpanded",
  rowId: orderId(rowKey),
  isExpanded,
});
/** The keys of the selected rows, by the path of their level. */
const selectedIn = (state: GridState) => {
  const rowKeys: Record<string, RowKey[]> = {};
  for (const rowId of select(state, topics.selectedRows()))
    (rowKeys[LevelPath.serialize(RowId.levelPath(rowId))] ??= []).push(RowId.rowKey(rowId));
  return rowKeys;
};
const selectedOrdersIn = (state: GridState) => selectedIn(state)[LevelPath.serialize(orders)] ?? [];
const blankRowIdIn = (state: GridState) => {
  const rows = state.rowsByLevel.get(orders)!;
  return RowId.createForEntity(orders, ListedRows.entryRowKey(rows)!);
};
const orders235 = run(loaded, setSelected(true, orderId("5"), orderId("2")), setSelected(true, orderId("3")));

describe("the selected rows", () => {
  it("are apart from each other, are read in listed order, and are said on each row", () => {
    expect(selectedOrdersIn(orders235)).toEqual(["2", "3", "5"]);
    expect(select(orders235, topics.row(orderId("2")))).toMatchObject({ isSelected: true, isSelectable: true });
    expect(select(orders235, topics.row(orderId("1")))).toMatchObject({ isSelected: false, isSelectable: true });
    const deselected = run(orders235, setSelected(false, orderId("3")));
    expect(selectedOrdersIn(deselected)).toEqual(["2", "5"]);
    expect(select(loaded, topics.selectedRows())).toEqual([]);
  });

  it("stay while the cursor moves, at Escape, at a refetch in another order and after the user's own sort", () => {
    const moved = run(
      orders235,
      { do: "press", rowId: orderId("1"), colId: "status", isDouble: false },
      keyCommand("ArrowDown", { hasShift: true }),
      keyCommand("Escape"),
      keyCommand("Escape"),
    );
    expect(selectedOrdersIn(moved)).toEqual(["2", "3", "5"]);
    const reversed = [...ORDERS].reverse();
    expect(selectedOrdersIn(refetch(moved, reversed))).toEqual(["5", "3", "2"]);
    const query = { sort: [{ colId: "status", direction: "descending" }] } as const;
    const sorting = run(moved, { do: "setQuery", path: orders, query });
    expect(selectedOrdersIn(sorting)).toEqual(["2", "3", "5"]);
    expect(selectedOrdersIn(answerFetch(sorting, reversed))).toEqual(["5", "3", "2"]);
  });

  it("can be of several levels, and those of an order's lines go when the order collapses or goes", () => {
    const withLines = answerFetch(
      answerFetch(run(loaded, setExpanded("1", true), setExpanded("2", true)), [line("a"), line("b")]),
      [line("a")],
    );
    const both = run(withLines, setSelected(true, lineId("1", "b"), lineId("2", "a"), orderId("2")));
    expect(selectedIn(both)).toEqual({
      [LevelPath.serialize(orders)]: ["2"],
      [LevelPath.serialize(linesOf("1"))]: ["b"],
      [LevelPath.serialize(linesOf("2"))]: ["a"],
    });
    expect(selectedIn(run(both, setExpanded("1", false)))).toEqual({
      [LevelPath.serialize(orders)]: ["2"],
      [LevelPath.serialize(linesOf("2"))]: ["a"],
    });
    expect(selectedIn(refetch(both, [order("1")]))).toEqual({ [LevelPath.serialize(linesOf("1"))]: ["b"] });
    expect(selectedIn(run(both, { do: "setAllRowsSelected", path: null, areSelected: false }))).toEqual({});
  });

  it("are counted in each level and in the grid, and a change in one level wakes no reader of another's count", () => {
    const countsIn = (state: GridState) =>
      [null, orders, linesOf("1"), linesOf("2")].map((path) => select(state, topics.selectedRowCount(path)));
    const withLines = answerFetch(run(loaded, setExpanded("1", true)), [line("a"), line("b")]);
    const both = run(withLines, setSelected(true, lineId("1", "a"), lineId("1", "b"), orderId("2")));
    expect(countsIn(both)).toEqual([3, 1, 2, 0]);

    const { state, invalidation } = send(both, setSelected(false, lineId("1", "a")));
    expect(countsIn(state)).toEqual([2, 1, 1, 0]);
    expect(isTopicCovered(invalidation, topics.selectedRowCount(linesOf("1")))).toBe(true);
    expect(isTopicCovered(invalidation, topics.selectedRowCount(orders))).toBe(false);
    expect(countsIn(run(state, setExpanded("1", false)))).toEqual([1, 1, 0, 0]);
  });

  it("are not gone through again when a level without any opens and gets its rows, as levels do in a scroll", () => {
    const opening = send(orders235, setExpanded("1", true));
    const [{ ticket }] = effectsOut(opening.state, "fetch");
    const answered = step(opening.state, {
      kind: "result",
      ticket,
      result: { kind: "rowsFetched", nodes: [line("a")] },
    });
    for (const { state, invalidation } of [opening, answered]) {
      expect(isTopicCovered(invalidation, topics.selectedRows())).toBe(false);
      expect(state.selectedRows).toBe(orders235.selectedRows);
    }
  });

  it("lose the rows that a filter, a page turn or a collapsed parent takes off the list", () => {
    const filtered = run(orders235, { do: "setQuery", path: orders, query: { filter: {} } as never });
    expect(selectedOrdersIn(answerFetch(filtered, [order("1"), order("5")]))).toEqual(["5"]);

    const paged = answerFetch(run(orders235, { do: "refetchWhenShown", path: orders }), ORDERS, {
      number: 1,
      isLast: false,
    });
    const turning = run(paged, { do: "setPage", path: orders, page: { number: 2 } });
    expect(selectedOrdersIn(turning)).toEqual(["2", "3", "5"]);
    expect(selectedOrdersIn(answerFetch(turning, [order("6")], { number: 2, isLast: true }))).toEqual([]);

    const tree = refetch(orders235, [order("1"), order("2", 1), order("3"), order("5")]);
    const collapsed = run(tree, { do: "setRowExpanded", rowId: orderId("1"), isExpanded: false });
    expect(selectedOrdersIn(collapsed)).toEqual(["3", "5"]);
  });

  it("stay when the renderer unmounts them", () => {
    const abilities = { writableLevelNames: ["orders"] };
    const reported = answerFetch(createGridState(structure, false, abilities, true, {}, {}, "reported"), ORDERS);
    const mount = (from: number, to: number): GridCommand => ({
      do: "setMountedRows",
      path: orders,
      rows: { from, to },
    });
    const scrolled = run(reported, mount(0, 3), setSelected(true, orderId("1")), mount(5, 7));
    expect(selectedOrdersIn(scrolled)).toEqual(["1"]);
    expect(selectedOrdersIn(run(scrolled, setAllSelected(true)))).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("are removed in one commit, and a row whose remove was refused stays selected", () => {
    const removing = run(orders235, { do: "removeRows", path: orders, rowKeys: selectedOrdersIn(orders235) });
    expect(effectsOut(removing, "commit")).toHaveLength(1);
    expect(selectedOrdersIn(removing)).toEqual(["2", "3", "5"]);
    const answered = answerCommit(
      removing,
      { kind: "saved" },
      { kind: "refused", reason: "It is paid." } as CommitResult,
      { kind: "saved" },
    );
    expect(selectedOrdersIn(answered)).toEqual(["3"]);
  });

  it("keep a new row when it is saved under another id", () => {
    const newRowId = blankRowIdIn(loaded);
    const cells = [{ rowKey: RowId.rowKey(newRowId), colId: "status", value: "s6" }];
    const added = run(loaded, { do: "writeCells", path: orders, cells }, setSelected(true, newRowId));
    const saving = run(added, { do: "submitDraft", path: orders, rowKey: RowId.rowKey(newRowId) });
    const saved = answerCommit(saving, { kind: "saved", value: { node: order("6") } });
    expect(selectedOrdersIn(saved)).toEqual(["6"]);
  });

  it("are none once the grid is disposed", () => {
    expect(select(run(orders235, { do: "dispose" }), topics.selectedRowCount(null))).toBe(0);
  });
});

describe("a row that cannot be selected", () => {
  it("refuses the command, which then selects no other row", () => {
    const tree = run(refetch(loaded, [order("1"), order("2", 1)]), {
      do: "setRowExpanded",
      rowId: orderId("1"),
      isExpanded: false,
    });
    const linesHidden = run(answerFetch(run(loaded, setExpanded("1", true)), [line("a")]), setExpanded("1", false));
    for (const [state, rowId, why] of [
      [loaded, headingId, "notSelectable"],
      [loaded, subtotalId, "notSelectable"],
      [loaded, blankRowIdIn(loaded), "notSelectable"],
      [loaded, orderId("9"), "noSuchRow"],
      [loaded, lineId("1", "a"), "noSuchLevel"],
      [tree, orderId("2"), "rowHidden"],
      [linesHidden, lineId("1", "a"), "levelHidden"],
    ] as const)
      expect(send(state, setSelected(true, orderId("1"), rowId)).reply).toEqual({ ok: false, refusal: { why } });
  });

  it("is passed over when all rows of the level are selected", () => {
    const all = run(loaded, setAllSelected(true));
    expect(selectedOrdersIn(all)).toEqual(["1", "2", "3", "4", "5"]);
    expect(selectedOrdersIn(run(all, setAllSelected(false)))).toEqual([]);
    expect(send(loaded, { do: "setAllRowsSelected", path: linesOf("1"), areSelected: true }).reply).toEqual({
      ok: false,
      refusal: { why: "noSuchLevel" },
    });
  });
});

describe("Shift+Space", () => {
  const shiftSpace = keyCommand(" ", { hasShift: true });
  const press = (rowId: RowId, colId: ColId = "status"): GridCommand => ({
    do: "press",
    rowId,
    colId,
    isDouble: false,
  });

  it("selects the rows of the range, across a subtotal, and deselects them when all are selected", () => {
    const range = run(loaded, press(orderId("3")), { do: "extendRange", rowId: orderId("4"), colId: "status" });
    const selected = run(range, shiftSpace);
    expect(selectedOrdersIn(selected)).toEqual(["3", "4"]);
    expect(selectedOrdersIn(run(selected, shiftSpace))).toEqual([]);
    const oneOfTwo = run(selected, setSelected(false, orderId("4")));
    expect(selectedOrdersIn(run(oneOfTwo, shiftSpace))).toEqual(["3", "4"]);
  });

  it("selects the cursor's row, also with the cursor on the whole row", () => {
    expect(selectedOrdersIn(run(loaded, press(orderId("2")), shiftSpace))).toEqual(["2"]);
    const onRow = run(loaded, { do: "moveCursor", to: { rowId: orderId("2") } });
    expect(selectedOrdersIn(run(onRow, shiftSpace))).toEqual(["2"]);
  });

  it("is not taken, and opens no editor, where no row can be selected", () => {
    for (const rowId of [blankRowIdIn(loaded), subtotalId]) {
      const before = run(loaded, press(rowId));
      const made = send(before, shiftSpace);
      expect(made.reply).toMatchObject({ isConsumed: false });
      expect(made.state).toBe(before);
    }
  });
});

describe("a level whose rows cannot be selected", () => {
  const { orders: ordersLevel, lines } = structure.levels;
  const withoutLines: GridStructure = {
    ...structure,
    levels: { orders: ordersLevel, lines: { ...lines, options: { areRowsSelectable: false } } },
  };
  const loadedOrders = answerFetch(createInteractive({}, withoutLines), ORDERS);
  const shown = answerFetch(run(loadedOrders, setExpanded("1", true)), [line("a"), line("b")]);

  it("says so of each row, refuses a command that names one, and passes them over when all are selected", () => {
    expect(select(shown, topics.row(lineId("1", "a")))).toMatchObject({ isSelectable: false });
    expect(select(shown, topics.row(orderId("1")))).toMatchObject({ isSelectable: true });
    const refusal = { ok: false, refusal: { why: "notSelectable" } };
    expect(send(shown, setSelected(true, lineId("1", "a"))).reply).toEqual(refusal);
    expect(send(shown, { do: "toggleRowSelected", rowId: lineId("1", "a"), hasShift: false }).reply).toEqual(refusal);
    expect(selectedIn(run(shown, { do: "setAllRowsSelected", path: linesOf("1"), areSelected: true }))).toEqual({});
  });

  it("does not take Shift+Space", () => {
    const onLine = run(shown, { do: "press", rowId: lineId("1", "a"), colId: "sku", isDouble: false });
    const made = send(onLine, keyCommand(" ", { hasShift: true }));
    expect(made.reply).toMatchObject({ isConsumed: false });
    expect(made.state).toBe(onLine);
  });
});

describe("a row that is toggled with Shift", () => {
  const toggle = (rowId: RowId, hasShift = false): GridCommand => ({ do: "toggleRowSelected", rowId, hasShift });

  it("adds the run from the row that was selected last, keeps the others, and leaves the cursor", () => {
    const state = run(
      loaded,
      { do: "press", rowId: orderId("4"), colId: "status", isDouble: false },
      toggle(orderId("5")),
      toggle(orderId("1")),
      toggle(orderId("3"), true),
    );
    expect(selectedOrdersIn(state)).toEqual(["1", "2", "3", "5"]);
    expect(select(state, topics.cursor())).toEqual({ at: "cell", rowId: orderId("4"), colId: "status" });
  });

  it("toggles its row alone when the start of the run is no longer selected or is of another level", () => {
    const off = run(loaded, toggle(orderId("1")), toggle(orderId("1")), toggle(orderId("3"), true));
    expect(selectedOrdersIn(off)).toEqual(["3"]);
    const withLines = answerFetch(run(loaded, setExpanded("1", true)), [line("a"), line("b")]);
    const inLines = run(withLines, toggle(orderId("2")), toggle(lineId("1", "b"), true));
    expect(selectedIn(inLines)).toEqual({
      [LevelPath.serialize(orders)]: ["2"],
      [LevelPath.serialize(linesOf("1"))]: ["b"],
    });
  });

  it("is refused on a subtotal", () => {
    expect(send(loaded, toggle(subtotalId)).reply).toEqual({ ok: false, refusal: { why: "notSelectable" } });
  });
});

describe("a grid whose interactionMode is row", () => {
  // With a column that could be edited in another grid.
  const { orders: ordersLevel, lines } = structure.levels;
  const rowList: GridStructure = {
    ...structure,
    levels: { orders: { ...ordersLevel, options: {} }, lines },
  };
  const list = answerFetch(createInteractive({ interactionMode: "row" }, rowList), ORDERS);
  const press = (rowKey: RowKey, hasShift = false): GridCommand => ({
    do: "pressRow",
    rowId: orderId(rowKey),
    hasShift,
  });
  const toggle = (rowKey: RowKey): GridCommand => ({
    do: "toggleRowSelected",
    rowId: orderId(rowKey),
    hasShift: false,
  });
  const shift = { hasShift: true };
  /** The key of the cursor's row, and those of the selected orders. */
  const inspect = (state: GridState) => {
    const cursor = select(state, topics.cursor());
    return [cursor.at === "row" ? RowId.rowKey(cursor.rowId) : cursor.at, selectedOrdersIn(state)];
  };

  it("selects the row that a press or a plain key brings the cursor to, and no other", () => {
    const first = run(list, press("2"));
    expect(inspect(first)).toEqual(["2", ["2"]]);
    const down = run(first, keyCommand("ArrowDown"));
    expect(inspect(down)).toEqual(["3", ["3"]]);
    // Past the subtotal, which a cursor on whole rows passes over.
    expect(inspect(run(down, keyCommand("ArrowDown")))).toEqual(["4", ["4"]]);
    expect(inspect(run(down, keyCommand("End", { hasControl: true })))).toEqual(["5", ["5"]]);
    expect(inspect(run(list, press("1"), toggle("3"), toggle("5"), press("2")))).toEqual(["2", ["2"]]);
  });

  it("selects exactly the run from its start with Shift, longer and shorter, by press and by key", () => {
    const pressed = run(list, press("2"), press("5", true));
    expect(inspect(pressed)).toEqual(["5", ["2", "3", "4", "5"]]);
    expect(inspect(run(pressed, keyCommand("ArrowUp", shift)))).toEqual(["4", ["2", "3", "4"]]);
    expect(inspect(run(pressed, press("1", true)))).toEqual(["1", ["1", "2"]]);
    const byKey = run(list, press("4"), keyCommand("End", { ...shift, hasControl: true }));
    expect(inspect(byKey)).toEqual(["5", ["4", "5"]]);
    expect(inspect(run(list, press("4"), keyCommand("ArrowDown", { ...shift, hasControl: true })))).toEqual(
      inspect(byKey),
    );
    const upwards = run(list, press("2"), keyCommand("ArrowUp", { ...shift, hasControl: true }));
    expect(selectedOrdersIn(upwards)).toEqual(["1", "2"]);
    // At the last row it stays, and a plain key starts anew.
    expect(inspect(run(byKey, keyCommand("ArrowDown", shift)))).toEqual(["5", ["4", "5"]]);
    expect(inspect(run(byKey, keyCommand("ArrowUp")))).toEqual(["4", ["4"]]);
  });

  it("passes over a subtotal when an answer leaves out the cursor's row", () => {
    // The column cannot be edited, because an answer never takes away a row that the user could be typing in.
    const readOnly: GridStructure = {
      ...rowList,
      levels: { orders: { ...rowList.levels.orders, columns: [{ id: "status" }] }, lines },
    };
    const readOnlyList = answerFetch(createInteractive({ interactionMode: "row" }, readOnly), ORDERS);
    const without3 = refetch(
      run(readOnlyList, press("3")),
      ORDERS.filter(({ rowKey }) => rowKey !== "3"),
    );
    expect(inspect(without3)).toEqual(["4", []]);
  });

  it("goes on past a subtotal with Shift and Down", () => {
    const state = run(list, press("3"), keyCommand("ArrowDown", shift));
    expect(inspect(state)).toEqual(["4", ["3", "4"]]);
  });

  it("adds and takes off one row by a toggle and by Shift+Space, and moves the cursor there", () => {
    const two = run(list, press("1"), toggle("4"));
    expect(inspect(two)).toEqual(["4", ["1", "4"]]);
    expect(inspect(run(two, toggle("1")))).toEqual(["1", ["4"]]);
    expect(inspect(run(two, keyCommand(" ", shift)))).toEqual(["4", ["1"]]);
    // The run with Shift begins at the row that was turned on last.
    expect(inspect(run(two, press("5", true)))).toEqual(["5", ["4", "5"]]);
  });

  it("selects nothing when the host moves the cursor", () => {
    const moved = run(list, press("1"), { do: "moveCursor", to: { rowId: orderId("3"), colId: "status" } });
    expect(inspect(moved)).toEqual(["3", ["1"]]);
    expect(inspect(run(moved, { do: "focusRow", rowId: orderId("5") }))).toEqual(["5", ["1"]]);
  });

  it("starts at the first row by a key when there is no cursor", () => {
    const withoutBlankRow = [order("1"), order("2")];
    const bare = answerFetch(createInteractive({ interactionMode: "row" }, rowList), withoutBlankRow);
    expect(inspect(run(bare, keyCommand("ArrowDown", { pressedOn: "grid" })))).toEqual(["1", ["1"]]);
  });

  it("opens no editor by a key or a command, though the column has one", () => {
    const state = run(list, press("1"), keyCommand("Enter"), keyCommand("x"));
    expect(inspect(state)).toEqual(["1", ["1"]]);
    const opening = send(state, {
      do: "openEdit",
      at: { rowId: orderId("1"), colId: "status" },
      start: { kind: "enter" },
    });
    expect(opening.reply).toEqual({ ok: false, refusal: { why: "notEditable" } });
  });
});

describe("a grid in which one row can be selected at once", () => {
  const toggle = (rowId: RowId, hasShift = false): GridCommand => ({ do: "toggleRowSelected", rowId, hasShift });
  const ofCells = answerFetch(createInteractive({ rowSelection: "single" }), ORDERS);
  const ofRows = answerFetch(createInteractive({ rowSelection: "single", interactionMode: "row" }), ORDERS);

  it("puts the row that is toggled in place of the one before, also in another level, and deselects it at a second toggle", () => {
    const pinned = run(ofCells, toggle(orderId("1")), toggle(orderId("3")));
    expect(selectedOrdersIn(pinned)).toEqual(["3"]);
    expect(selectedOrdersIn(run(pinned, toggle(orderId("3"))))).toEqual([]);
    const withLines = answerFetch(run(pinned, setExpanded("1", true)), [line("a")]);
    expect(selectedIn(run(withLines, toggle(lineId("1", "a"))))).toEqual({
      [LevelPath.serialize(linesOf("1"))]: ["a"],
    });
  });

  it("keeps the selected row while the cursor moves from cell to cell", () => {
    const pinned = run(ofCells, toggle(orderId("3")));
    const moved = run(pinned, { do: "press", rowId: orderId("1"), colId: "status", isDouble: false });
    expect(selectedOrdersIn(run(moved, keyCommand("ArrowDown")))).toEqual(["3"]);
  });

  it("selects no run with Shift, by a toggle, by a press on a row, by an arrow or from a range of cells", () => {
    expect(selectedOrdersIn(run(ofCells, toggle(orderId("1")), toggle(orderId("3"), true)))).toEqual(["3"]);
    const pressed = run(
      ofRows,
      { do: "pressRow", rowId: orderId("1"), hasShift: false },
      { do: "pressRow", rowId: orderId("3"), hasShift: true },
    );
    expect(selectedOrdersIn(pressed)).toEqual(["3"]);
    expect(selectedOrdersIn(run(pressed, keyCommand("ArrowDown", { hasShift: true })))).toEqual(["4"]);
    const range = run(
      ofCells,
      { do: "press", rowId: orderId("1"), colId: "status", isDouble: false },
      { do: "extendRange", rowId: orderId("3"), colId: "status" },
      keyCommand(" ", { hasShift: true }),
    );
    expect(selectedOrdersIn(range)).toEqual(["3"]);
  });

  it("refuses a host that selects several rows or a whole level, and lets it deselect them", () => {
    const pinned = run(ofCells, setSelected(true, orderId("2")));
    const refused = { ok: false, refusal: { why: "selectsOneRow" } };
    expect(send(pinned, setSelected(true, orderId("1"), orderId("3"))).reply).toEqual(refused);
    expect(send(pinned, setAllSelected(true)).reply).toEqual(refused);
    expect(selectedOrdersIn(run(pinned, setSelected(true, orderId("1"))))).toEqual(["1"]);
    expect(selectedOrdersIn(run(pinned, setSelected(true)))).toEqual(["2"]);
    expect(selectedOrdersIn(run(pinned, setAllSelected(false)))).toEqual([]);
  });
});
