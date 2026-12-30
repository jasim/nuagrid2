import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import { Cursor } from "../cursor";
import type { GridStructure } from "../open-levels";
import { LevelPath, RowId, type CellActivation, type LevelRow, type RowNode } from "../shared";
import { createGridState, transition, type GridCommand, type GridInput, type GridState } from "./index";

// Orders with lines under them. The number of an order opens the order, and its cell has the expansion control too.
// The customer opens the customer, on orders that have one. The note opens the note's history and can be edited.
const hasCustomer = (row: LevelRow) => row.values.customer !== null;
const openOrder: CellActivation = { canActivate: hasCustomer, run: () => {} };
const openCustomer: CellActivation = { canActivate: hasCustomer, run: () => {} };
const openHistory: CellActivation = { run: () => {} };
const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: {
      columns: [
        { id: "number", hasExpansionControl: true, activation: openOrder },
        { id: "customer", activation: openCustomer },
        { id: "note", edit: { startsOn: ["enter", "type"] }, activation: openHistory },
      ],
      childLevels: ["lines"],
    },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const order = (rowKey: string, customer: string | null, part: Partial<RowNode> = {}): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { number: rowKey, customer, note: "" },
  ...part,
});
const NODES = [
  order("open", "Northwind", {
    kind: "group-header",
    group: { colId: "status", key: "open", label: "Open", count: 3 },
  }),
  order("1002", "Northwind", { depth: 1 }),
  order("1003", null, { depth: 1 }),
  order("1004", "Northwind", { kind: "computed-record", depth: 1 }),
  order("total", "Northwind", { kind: "summary" }),
];
const heading = RowId.create(orders, "group", "open");
const total = RowId.create(orders, "summary", "total");
const id = (rowKey: string) => RowId.createForEntity(orders, rowKey);

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput) {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });

function loadOrders(): GridState {
  const state = createGridState(structure, false, { writableLevelNames: ["orders"] });
  const tickets: string[] = [];
  state.effects.forEach((effect, ticket) => void (effect.kind === "fetch" && tickets.push(ticket)));
  return step(state, { kind: "result", ticket: tickets[0], result: { kind: "rowsFetched", nodes: NODES } }).state;
}

/** What `key` does on the cell: which action it runs and with what, whether the grid uses it, and whether the state is the same object. */
function press(rowId: RowId, colId: string, key: "Enter" | " ") {
  const moved = send(loadOrders(), { do: "moveCursor", to: { rowId, colId } });
  expect(moved.reply).toMatchObject({ ok: true });
  const { state, reply, notices } = send(moved.state, keyCommand(key));
  return {
    state,
    actions: notices.flatMap((notice) => (notice.kind === "cellActivated" ? [notice] : [])),
    isConsumed: reply.ok && reply.isConsumed,
    isSameState: state === moved.state,
  };
}
const isExpanded = (state: GridState, rowId: RowId) => select(state, topics.row(rowId))?.isDetailsExpanded;

describe("the action of a cell", () => {
  it("is run by Enter and by Space on a cell that cannot be edited, with its value, row and path", () => {
    for (const key of ["Enter", " "] as const) {
      const { actions, isConsumed, isSameState } = press(id("1002"), "customer", key);
      expect(actions).toMatchObject([
        { activation: openCustomer, context: { value: "Northwind", row: { id: id("1002") }, path: orders } },
      ]);
      expect({ isConsumed, isSameState }).toEqual({ isConsumed: true, isSameState: true });
    }
  });

  it("is run by Space on a cell that can be edited, which Enter edits", () => {
    const entered = press(id("1002"), "note", "Enter");
    expect(entered.actions).toEqual([]);
    expect(Cursor.editOf(entered.state.cursor)).toMatchObject({ opened: { start: { kind: "enter" } } });

    const spaced = press(id("1002"), "note", " ");
    expect(spaced).toMatchObject({ actions: [{ activation: openHistory }], isConsumed: true, isSameState: true });
  });

  it("is run by Enter on a cell with the expansion control, where Space expands", () => {
    const entered = press(id("1002"), "number", "Enter");
    expect(entered).toMatchObject({ actions: [{ activation: openOrder }], isConsumed: true, isSameState: true });

    const spaced = press(id("1002"), "number", " ");
    expect(spaced).toMatchObject({ actions: [], isConsumed: true });
    expect(isExpanded(spaced.state, id("1002"))).toBe(true);
  });

  it("is not there where `canActivate` says no: Enter expands, and with nothing to expand is left to the page", () => {
    const onNumber = press(id("1003"), "number", "Enter");
    expect(onNumber).toMatchObject({ actions: [], isConsumed: true });
    expect(isExpanded(onNumber.state, id("1003"))).toBe(true);

    for (const key of ["Enter", " "] as const)
      expect(press(id("1003"), "customer", key)).toMatchObject({ actions: [], isConsumed: false, isSameState: true });
  });

  it("is run by neither key on a computed record, a heading or a total", () => {
    for (const rowId of [id("1004"), heading, total])
      for (const colId of ["number", "customer", "note"])
        for (const key of ["Enter", " "] as const) expect(press(rowId, colId, key).actions).toEqual([]);
  });
});
