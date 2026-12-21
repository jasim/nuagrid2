import { describe, expect, it } from "vitest";
import { LevelPath, RowId, type RowNode } from "../core/shared";
import { createGridState, transition, type GridState } from "../core/transition";
import { shallowEqual } from "../shell/store/snapshot-store";
import { select, topics, type Topic } from "./index";

// What a level and its rows show as they load and expand is tested with the
// transition that changes them. Here is what the cursor adds, and what every
// view promises to those who keep it.

const orders = LevelPath.root("orders");
const r1 = RowId.createForEntity(orders, "1");
const r2 = RowId.createForEntity(orders, "2");
const order = (rowKey: string): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { customer: `Customer ${rowKey}`, amount: 10 },
});

const start = createGridState(
  {
    rootLevel: "orders",
    levels: {
      orders: { columns: [{ id: "customer" }, { id: "amount" }], childLevels: ["lines"] },
      lines: { columns: [], childLevels: [] },
    },
  },
  false,
);

/** Two loaded orders, the first expanded. */
const loaded: GridState = ((state) => {
  let next = state;
  state.effects.forEach((effect, ticket) => {
    if (effect.kind !== "fetch") return;
    next = transition(state, { kind: "result", ticket, result: { kind: "rowsFetched", nodes: [order("1"), order("2")] } }).state;
  });
  return transition(next, { kind: "command", command: { do: "setDetailsExpanded", rowId: r1, expanded: true } }).state;
})(start);

/** `loaded` after a command that moves the cursor. */
const withCursor = (to: { readonly rowId: RowId; readonly colId?: string } | null): GridState =>
  transition(loaded, { kind: "command", command: { do: "moveCursor", to } }).state;
const onCell = withCursor({ rowId: r1, colId: "customer" });

describe("selecting a view", () => {
  it("shows a cursor on a cell on that cell, and on no other cell nor any row", () => {
    expect(select(onCell, topics.cursor())).toEqual({ at: "cell", rowId: r1, colId: "customer" });
    expect(select(onCell, topics.cell(r1, "customer"))).toEqual({ value: "Customer 1", isCursor: true, isTabStop: true });
    expect(select(onCell, topics.cell(r1, "amount"))).toEqual({ value: 10, isCursor: false, isTabStop: false });
    expect(select(onCell, topics.cell(r2, "customer"))?.isCursor).toBe(false);
    expect(select(onCell, topics.row(r1))?.isCursor).toBe(false);
  });

  it("shows a cursor on a whole row on the row, and on none of its cells", () => {
    const state = withCursor({ rowId: r2 });
    expect(select(state, topics.cursor())).toEqual({ at: "row", rowId: r2 });
    expect(select(state, topics.row(r2))?.isCursor).toBe(true);
    expect(select(state, topics.row(r1))?.isCursor).toBe(false);
    expect(select(state, topics.cell(r2, "customer"))?.isCursor).toBe(false);
    expect(select(state, topics.cell(r1, "customer"))?.isTabStop).toBe(false);
  });

  it("makes the first cell of the first row that can hold the cursor the tab stop while there is no cursor, and only it", () => {
    const tabStops = (state: GridState) =>
      [r1, r2].flatMap((rowId) => ["customer", "amount"].filter((colId) => select(state, topics.cell(rowId, colId))?.isTabStop).map((colId) => `${RowId.rowKey(rowId)}.${colId}`));
    expect(tabStops(loaded)).toEqual(["1.customer"]);
    expect(tabStops(withCursor({ rowId: r2, colId: "amount" }))).toEqual(["2.amount"]);
    expect(tabStops(withCursor(null))).toEqual(["1.customer"]);
  });

  it("gives the same fields for the same state, so nobody is woken for nothing", () => {
    const every: Topic<unknown>[] = [
      topics.grid(),
      topics.openLevels(),
      topics.cursor(),
      topics.level(orders),
      topics.rowSequence(orders),
      topics.listedRows(orders),
      ...[r1, r2].flatMap((rowId) => [
        topics.row(rowId),
        topics.rowValues(rowId),
        topics.cell(rowId, "customer"),
      ]),
    ];
    for (const topic of every) {
      expect(select(onCell, topic)).toBeDefined();
      expect(shallowEqual(select(onCell, topic), select(onCell, topic)), topic.kind).toBe(true);
    }
  });

  it("gives nothing for a level or a row that is not there, as one that React still draws may not be", () => {
    const gone = RowId.createForEntity(orders, "9");
    const closed = LevelPath.child(orders, "9", "lines");
    const missing: Topic<unknown>[] = [
      topics.level(closed),
      topics.rowSequence(closed),
      topics.listedRows(closed),
      topics.row(RowId.createForEntity(closed, "a")),
      topics.row(gone),
      topics.rowValues(gone),
      topics.cell(gone, "customer"),
    ];
    for (const topic of missing) expect(select(loaded, topic)).toBeUndefined();
  });
});
