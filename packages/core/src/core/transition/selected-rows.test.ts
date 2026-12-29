import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import type { GridEffect, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import type { GridStructure } from "../open-levels";
import { LevelPath, RowId, type ColId, type CommitResult, type RowKey, type RowNode } from "../shared";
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
      rowHeaderColumn: "empty-selectable-cell",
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
    expect(run(orders235, { do: "dispose" }).selectedRowIds.size).toBe(0);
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

  it("is not taken in a level without checkboxes, where nothing would show the selection", () => {
    const withLines = answerFetch(run(loaded, setExpanded("1", true)), [line("a")]);
    const onLine = run(withLines, press(lineId("1", "a"), "sku"));
    const made = send(onLine, shiftSpace);
    expect(made.reply).toMatchObject({ isConsumed: false });
    expect(made.state).toBe(onLine);
  });
});
