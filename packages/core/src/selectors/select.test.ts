import { describe, expect, it } from "vitest";
import { LevelPath, RowId, type CursorState, type RowNode } from "../core/shared";
import { createGridState, transition, type GridState } from "../core/transition";
import { shallowEqual } from "../shell/store/snapshot-store";
import { select, topics, type Topic } from "./index";

// What a level and its rows show as they load and expand is tested with the
// transition that changes them. Here is what the cursor adds, which nothing
// moves yet, and what every view promises to those who keep it.

const orders = LevelPath.root("orders");
const r1 = RowId.createEntityRowId(orders, "1");
const r2 = RowId.createEntityRowId(orders, "2");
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
  ["1"],
);
const levelId = select(start, topics.grid()).rootLevelId;

/** Two loaded orders, the first expanded. */
const loaded: GridState = (["dataSourceLevel", "fetch"] as const).reduce((state, kind) => {
  let next = state;
  state.effects.forEach((effect, ticket) => {
    if (effect.kind !== kind) return;
    const result =
      kind === "dataSourceLevel" ? ({ kind: "dataSourceLevelReceived" } as const) : ({ kind: "rowsFetched", nodes: [order("1"), order("2")] } as const);
    next = transition(state, { kind: "result", ticket, result, elapsedMs: 0, rowKeys: [] }).state;
  });
  return next;
}, start);

const edit = { id: 7, start: { gesture: "enter" } } as const;
const withCursor = (cursor: CursorState): GridState => ({ ...loaded, cursor });
const editing = withCursor({ at: "cell", levelId, rowId: r1, colId: "customer", edit });

describe("selecting a view", () => {
  it("shows the cursor and its edit on its own level, row and cell, and on no other", () => {
    expect(select(editing, topics.cursor())).toEqual({ at: "cell", levelId, rowId: r1, colId: "customer", editId: 7 });
    expect(select(editing, topics.level(levelId))?.hasCursor).toBe(true);
    expect(select(editing, topics.row(levelId, r1))?.cursorAt).toBe("cell");
    expect(select(editing, topics.row(levelId, r2))?.cursorAt).toBe("none");
    expect(select(editing, topics.cell(levelId, r1, "customer"))).toEqual({
      value: "Customer 1",
      isCursor: true,
      edit,
    });
    expect(select(editing, topics.cell(levelId, r1, "amount"))).toEqual({ value: 10, isCursor: false, edit: null });
    expect(select(editing, topics.cell(levelId, r2, "customer"))).toMatchObject({ isCursor: false, edit: null });
  });

  it("shows a cursor on a whole row on the row, and on none of its cells", () => {
    const state = withCursor({ at: "row", levelId, rowId: r2 });
    expect(select(state, topics.cursor())).toEqual({ at: "row", levelId, rowId: r2 });
    expect(select(state, topics.row(levelId, r2))?.cursorAt).toBe("row");
    expect(select(state, topics.cell(levelId, r2, "customer"))?.isCursor).toBe(false);
  });

  it("gives the same fields for the same state, so nobody is woken for nothing", () => {
    const every: Topic<unknown>[] = [
      topics.grid(),
      topics.openLevels(),
      topics.cursor(),
      topics.level(levelId),
      topics.rowSequence(levelId),
      topics.listedRows(levelId),
      ...[r1, r2].flatMap((rowId) => [
        topics.row(levelId, rowId),
        topics.rowValues(levelId, rowId),
        topics.cell(levelId, rowId, "customer"),
      ]),
    ];
    for (const topic of every) {
      expect(select(editing, topic)).toBeDefined();
      expect(shallowEqual(select(editing, topic), select(editing, topic)), topic.kind).toBe(true);
    }
  });

  it("gives nothing for a level or a row that is not there, as one that React still draws may not be", () => {
    const gone = RowId.createEntityRowId(orders, "9");
    const missing: Topic<unknown>[] = [
      topics.level(99),
      topics.rowSequence(99),
      topics.listedRows(99),
      topics.row(99, r1),
      topics.row(levelId, gone),
      topics.rowValues(levelId, gone),
      topics.cell(levelId, gone, "customer"),
    ];
    for (const topic of missing) expect(select(loaded, topic)).toBeUndefined();
  });
});
