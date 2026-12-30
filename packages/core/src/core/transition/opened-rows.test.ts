import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { ListedRows } from "../listed-rows";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { LevelPath, RowId, type ColId, type RowActivationGesture, type RowNode } from "../shared";
import { createGridState, transition, type GridCommand, type GridInput, type GridState } from "./index";

// Orders with lines under them. The number has the expansion control, the total has nothing of its own to do, the
// customer opens the customer on orders that have one, and the note can be edited.
const orders = LevelPath.root("orders");
const order = (rowKey: string, customer: string | null, part: Partial<RowNode> = {}): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { number: rowKey, total: 10, customer, note: "" },
  ...part,
});
const NODES = [
  order("open", null, { kind: "group-header", group: { colId: "status", key: "open", label: "Open", count: 3 } }),
  order("1002", "Northwind", { depth: 1 }),
  order("1003", null, { depth: 1 }),
  order("1004", "Northwind", { kind: "computed-record", depth: 1 }),
  order("sum", null, { kind: "summary" }),
];
const heading = RowId.create(orders, "group", "open");
const summary = RowId.create(orders, "summary", "sum");
const id = (rowKey: string) => RowId.createForEntity(orders, rowKey);

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput) {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });

/** The orders, in a level whose rows the user opens by `activatesRowsOn`. */
function loadOrders(activatesRowsOn?: readonly RowActivationGesture[]): GridState {
  const structure = {
    rootLevelName: "orders",
    levels: {
      orders: {
        columns: [
          { id: "number", hasExpansionControl: true },
          { id: "total" },
          {
            id: "customer",
            activation: { canActivate: (row: { values: RowNode["values"] }) => row.values.customer !== null, run() {} },
          },
          { id: "note", edit: { startsOn: ["enter", "type"] as const } },
        ],
        childLevels: ["lines"],
        options: { canCreateDrafts: true, activatesRowsOn },
      },
      lines: { columns: [{ id: "sku" }], childLevels: [] },
    },
  };
  const state = createGridState(structure, false, { writableLevelNames: ["orders"] });
  const tickets: string[] = [];
  state.effects.forEach((effect, ticket) => void (effect.kind === "fetch" && tickets.push(ticket)));
  return step(state, { kind: "result", ticket: tickets[0], result: { kind: "rowsFetched", nodes: NODES } }).state;
}

/** Sends `command` and gives the rows that it opened. */
function sendAndSeeOpened(state: GridState, command: GridCommand) {
  const made = send(state, command);
  const opened = made.notices.flatMap((notice) => (notice.kind === "rowActivated" ? [notice] : []));
  return { ...made, opened, isSameState: made.state === state };
}

/** Presses Enter on the cell, or on the whole row when `colId` is left out. */
function pressEnter(state: GridState, rowId: RowId, colId?: ColId) {
  const moved = send(state, { do: "moveCursor", to: { rowId, colId } });
  expect(moved.reply).toMatchObject({ ok: true });
  return sendAndSeeOpened(moved.state, keyCommand("Enter"));
}
const CONSUMED = { ok: true, isConsumed: true };
const LEFT_TO_THE_PAGE = { opened: [], reply: { ok: true, isConsumed: false }, isSameState: true };

/** The row in which the user types a new order, and a new order that is not saved. */
function newRowsOf(state: GridState) {
  const entryRowKey = ListedRows.entryRowKey(state.rowsByLevel.get(orders)!)!;
  const added = send(state, { do: "addDraft", path: orders, values: { total: 5 } });
  if (!added.reply.ok || !added.reply.rowId) throw new Error("The new row was refused");
  return { state: added.state, rowIds: [id(entryRowKey), added.reply.rowId] };
}

describe("Enter, in a level that opens its rows on it", () => {
  const state = loadOrders(["enter"]);

  it("opens a record and a computed record, from a cell with nothing of its own to do and from the whole row", () => {
    for (const rowId of [id("1002"), id("1004")])
      for (const colId of ["total", undefined])
        expect(pressEnter(state, rowId, colId)).toMatchObject({
          opened: [{ row: { id: rowId }, path: orders }],
          reply: CONSUMED,
          isSameState: true,
        });
  });

  it("does what the cell has to do first: it edits, runs the action or expands, and opens no row", () => {
    const onNote = pressEnter(state, id("1002"), "note");
    expect(onNote).toMatchObject({ opened: [], reply: CONSUMED });
    expect(Cursor.editOf(onNote.state.cursor)).not.toBeNull();

    const onCustomer = pressEnter(state, id("1002"), "customer");
    expect(onCustomer.opened).toEqual([]);
    expect(onCustomer.notices).toMatchObject([{ kind: "cellActivated" }]);

    const onNumber = pressEnter(state, id("1002"), "number");
    expect(onNumber).toMatchObject({ opened: [], reply: CONSUMED, isSameState: false });
  });

  it("opens the row from a cell whose action is not there on that row", () => {
    expect(pressEnter(state, id("1003"), "customer").opened).toMatchObject([{ row: { id: id("1003") } }]);
  });

  it("never opens a heading, a total or a new row", () => {
    expect(pressEnter(state, heading, "total")).toMatchObject({ opened: [], reply: CONSUMED, isSameState: false });
    expect(pressEnter(state, summary, "total")).toMatchObject(LEFT_TO_THE_PAGE);
    const { state: withNewRow, rowIds } = newRowsOf(state);
    for (const rowId of rowIds) expect(pressEnter(withNewRow, rowId, "total")).toMatchObject(LEFT_TO_THE_PAGE);
  });
});

it("Enter is left to the page in a level that does not open its rows on it", () => {
  for (const state of [loadOrders(), loadOrders(["press"])])
    for (const colId of ["total", undefined])
      expect(pressEnter(state, id("1002"), colId)).toMatchObject(LEFT_TO_THE_PAGE);
});

describe("the command activateRow", () => {
  it("opens a row whatever `activatesRowsOn` says, and leaves the state as it was", () => {
    for (const state of [loadOrders(), loadOrders(["enter"])])
      expect(sendAndSeeOpened(state, { do: "activateRow", rowId: id("1002") })).toMatchObject({
        opened: [{ row: { id: id("1002"), values: { customer: "Northwind" } }, path: orders }],
        reply: { ok: true },
        isSameState: true,
      });
  });

  it("is refused for a heading, a total, a new row and a row that is not there", () => {
    const { state, rowIds } = newRowsOf(loadOrders());
    const whyRefused = (rowId: RowId) => {
      const { opened, reply } = sendAndSeeOpened(state, { do: "activateRow", rowId });
      expect(opened).toEqual([]);
      return reply.ok ? null : reply.refusal.why;
    };
    for (const rowId of [heading, summary, ...rowIds]) expect(whyRefused(rowId)).toBe("notActivatable");
    expect(whyRefused(id("9999"))).toBe("noSuchRow");
  });

  it("saves an open edit first, and is refused while its text cannot be parsed", () => {
    const { state } = pressEnter(loadOrders(), id("1002"), "note");
    const { editId } = Cursor.editOf(state.cursor)!.opened;
    const report = (value: { kind: "value"; value: string } | { kind: "unparsed" }) =>
      send(state, { do: "reportEditValue", editId, report: value }).state;

    const typed = sendAndSeeOpened(report({ kind: "value", value: "Call first" }), {
      do: "activateRow",
      rowId: id("1002"),
    });
    expect(typed.opened).toMatchObject([{ row: { id: id("1002"), values: { note: "Call first" } } }]);
    expect(Cursor.editOf(typed.state.cursor)).toBeNull();
    expect(DataSync.hasUnfinishedWrites(typed.state.sync)).toBe(true);

    const unparsed = sendAndSeeOpened(report({ kind: "unparsed" }), { do: "activateRow", rowId: id("1003") });
    expect(unparsed).toMatchObject({ opened: [], reply: { refusal: { why: "editUnparsed" } }, isSameState: true });
  });
});
