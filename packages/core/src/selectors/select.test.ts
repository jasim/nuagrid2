import { describe, expect, it } from "vitest";
import { LevelPath, RowId, type CursorState, type RowNode } from "../core/shared";
import { createGridState, transition, type GridState } from "../core/transition";
import { shallowEqual } from "../shell/store/snapshot-store";
import { select, topics, type Topic } from "./index";

// What a level and its rows show as they load and expand is tested with the
// transition that changes them. Here is what the cursor adds, which nothing
// moves yet, and what every view promises to those who keep it.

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

const edit = { id: 7, start: { gesture: "enter" } } as const;
const withCursor = (cursor: CursorState): GridState => ({ ...loaded, cursor });
const editing = withCursor({ at: "cell", rowId: r1, colId: "customer", edit });

describe("selecting a view", () => {
  it("shows the cursor and its edit on its own level, row and cell, and on no other", () => {
    expect(select(editing, topics.cursor())).toEqual({ at: "cell", rowId: r1, colId: "customer", editId: 7 });
    expect(select(editing, topics.level(orders))?.hasCursor).toBe(true);
    expect(select(editing, topics.level(LevelPath.child(orders, "1", "lines")))?.hasCursor).toBe(false);
    expect(select(editing, topics.row(r1))?.cursorAt).toBe("cell");
    expect(select(editing, topics.row(r2))?.cursorAt).toBe("none");
    expect(select(editing, topics.cell(r1, "customer"))).toEqual({
      value: "Customer 1",
      isCursor: true,
      edit,
    });
    expect(select(editing, topics.cell(r1, "amount"))).toEqual({ value: 10, isCursor: false, edit: null });
    expect(select(editing, topics.cell(r2, "customer"))).toMatchObject({ isCursor: false, edit: null });
  });

  it("shows a cursor on a whole row on the row, and on none of its cells", () => {
    const state = withCursor({ at: "row", rowId: r2 });
    expect(select(state, topics.cursor())).toEqual({ at: "row", rowId: r2 });
    expect(select(state, topics.row(r2))?.cursorAt).toBe("row");
    expect(select(state, topics.cell(r2, "customer"))?.isCursor).toBe(false);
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
      expect(select(editing, topic)).toBeDefined();
      expect(shallowEqual(select(editing, topic), select(editing, topic)), topic.kind).toBe(true);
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
