import { describe, expect, it } from "vitest";
import { makeEntityRowId, rootPath, type CursorState, type TreeNode } from "../core/shared";
import { createGridState, transition, type GridState } from "../core/transition";
import { shallowEqual } from "../shell/store/snapshot-store";
import { select, topics, type Topic } from "./index";

// What a level and its rows show as they load and expand is tested with the
// transition that changes them. Here is what the cursor adds, which nothing
// moves yet, and what every view promises to those who keep it.

const orders = rootPath("orders");
const r1 = makeEntityRowId(orders, "1");
const r2 = makeEntityRowId(orders, "2");
const order = (rowKey: string): TreeNode => ({
  rowKey,
  levelName: "orders",
  columns: { customer: `Customer ${rowKey}`, amount: 10 },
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
const level = select(start, topics.grid()).rootLevel;

/** Two loaded orders, the first expanded. */
const loaded: GridState = (["level", "fetch"] as const).reduce((state, kind) => {
  let next = state;
  state.effects.forEach((effect, ticket) => {
    if (effect.kind !== kind) return;
    const result =
      kind === "level" ? ({ kind: "dataSourceLevelReceived" } as const) : ({ kind: "rowsFetched", nodes: [order("1"), order("2")] } as const);
    next = transition(state, { kind: "result", ticket, result, elapsedMs: 0, rowKeys: [] }).state;
  });
  return next;
}, start);

const edit = { id: 7, start: { trigger: "enter" } } as const;
const withCursor = (cursor: CursorState): GridState => ({ ...loaded, cursor });
const editing = withCursor({ at: "cell", level, row: r1, col: "customer", edit });

describe("selecting a view", () => {
  it("shows the cursor and its edit on its own level, row and cell, and on no other", () => {
    expect(select(editing, topics.cursor())).toEqual({ at: "cell", level, row: r1, col: "customer", edit: 7 });
    expect(select(editing, topics.level(level))?.hasCursor).toBe(true);
    expect(select(editing, topics.row(level, r1))?.cursor).toBe("cell");
    expect(select(editing, topics.row(level, r2))?.cursor).toBe("none");
    expect(select(editing, topics.cell(level, r1, "customer"))).toEqual({ value: "Customer 1", isCursor: true, edit });
    expect(select(editing, topics.cell(level, r1, "amount"))).toEqual({ value: 10, isCursor: false, edit: null });
    expect(select(editing, topics.cell(level, r2, "customer"))).toMatchObject({ isCursor: false, edit: null });
  });

  it("shows a cursor on a whole row on the row, and on none of its cells", () => {
    const state = withCursor({ at: "row", level, row: r2 });
    expect(select(state, topics.cursor())).toEqual({ at: "row", level, row: r2 });
    expect(select(state, topics.row(level, r2))?.cursor).toBe("row");
    expect(select(state, topics.cell(level, r2, "customer"))?.isCursor).toBe(false);
  });

  it("gives the same fields for the same state, so nobody is woken for nothing", () => {
    const every: Topic<unknown>[] = [
      topics.grid(),
      topics.levels(),
      topics.cursor(),
      topics.level(level),
      topics.sequence(level),
      topics.rows(level),
      ...[r1, r2].flatMap((row) => [
        topics.row(level, row),
        topics.rowData(level, row),
        topics.cell(level, row, "customer"),
      ]),
    ];
    for (const topic of every) {
      expect(select(editing, topic)).toBeDefined();
      expect(shallowEqual(select(editing, topic), select(editing, topic)), topic.t).toBe(true);
    }
  });

  it("gives nothing for a level or a row that is not there, as one that React still draws may not be", () => {
    const gone = makeEntityRowId(orders, "9");
    const missing: Topic<unknown>[] = [
      topics.level(99),
      topics.sequence(99),
      topics.rows(99),
      topics.row(99, r1),
      topics.row(level, gone),
      topics.rowData(level, gone),
      topics.cell(level, gone, "customer"),
    ];
    for (const topic of missing) expect(select(loaded, topic)).toBeUndefined();
  });
});
