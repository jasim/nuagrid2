import { describe, expect, it } from "vitest";
import { select, topics } from "../../selectors";
import { childPath, makeEntityRowId, makeRowId, rootPath, type TreeNode } from "../shared";
import { createGridState, transition, type GridCommand, type GridState, type GridStructure } from "./index";

const structure: GridStructure = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: ["lots"] },
    lots: { columns: [{ id: "lot" }], childLevels: [] },
  },
};

const line: TreeNode = {
  rowKey: "a",
  levelName: "lines",
  columns: { sku: "BEAN" },
  children: { lots: [{ rowKey: "x", levelName: "lots", columns: { lot: "L1" } }] },
};
const order1: TreeNode = {
  rowKey: "1",
  levelName: "orders",
  columns: { customer: "Northwind" },
  children: { lines: [line] },
};
const order2: TreeNode = { rowKey: "2", levelName: "orders", columns: { customer: "Contoso" } };
const total: TreeNode = { rowKey: "total", levelName: "orders", columns: {}, kind: "summary" };

const orders = rootPath("orders");
const lines = childPath(orders, "1", "lines");
const order1Id = makeEntityRowId(orders, "1");
const order2Id = makeEntityRowId(orders, "2");
const lineId = makeEntityRowId(lines, "a");

const run = (state: GridState, command: GridCommand) => transition(state, { command });
const rootRow = (state: GridState, row = order1Id) => select(state, topics.row(state.rootLevel, row));

describe("expanding rows", () => {
  it("starts with every row, no row, or the named rows expanded", () => {
    const expanded = (defaultExpanded: "all" | "none" | string[]) => {
      const state = createGridState(structure, [order1, order2], defaultExpanded);
      return [order1Id, order2Id].map((row) => rootRow(state, row)?.detailsExpanded);
    };
    expect(expanded("all")).toEqual([true, true]);
    expect(expanded("none")).toEqual([false, false]);
    expect(expanded(["2"])).toEqual([false, true]);
  });

  it("shows a row's child level when expanded, hides it when collapsed, and reports only that row", () => {
    const start = createGridState(structure, [order1, order2], "none");
    const toggle: GridCommand = { do: "toggleDetails", level: start.rootLevel, row: order1Id };

    const opened = run(start, toggle);
    expect(opened.reply).toEqual({ ok: true });
    expect(opened.topics.scopes).toEqual([topics.row(start.rootLevel, order1Id)]);
    const [linesLevel] = rootRow(opened.state)!.details;
    expect(select(opened.state, topics.sequence(linesLevel))?.rows.map((row) => row.id)).toEqual([lineId]);

    const closed = run(opened.state, toggle);
    expect(rootRow(closed.state)).toMatchObject({ detailsExpanded: false, details: [] });
  });

  it("refuses to toggle a row that is gone or that never expands, and leaves the state alone", () => {
    const state = createGridState(structure, [order1, total], "all");
    for (const row of [order2Id, makeRowId(orders, "summary", "total")]) {
      const made = run(state, { do: "toggleDetails", level: state.rootLevel, row });
      expect(made.reply).toEqual({ ok: false });
      expect(made.state).toBe(state);
    }
  });
});

describe("replacing the data", () => {
  it("keeps rows expanded by identity, and starts new rows collapsed", () => {
    const start = createGridState(structure, [order1], "all");
    const { state } = run(start, {
      do: "setData",
      structure,
      data: [order2, { ...order1, columns: { customer: "Renamed" } }],
    });

    expect(select(state, topics.sequence(state.rootLevel))?.rows.map((row) => row.id)).toEqual([order2Id, order1Id]);
    expect(rootRow(state)).toMatchObject({ detailsExpanded: true, row: { columns: { customer: "Renamed" } } });
    expect(rootRow(state, order2Id)?.detailsExpanded).toBe(false);
  });

  it("restores the expansion of a row, and of the rows under it, when it comes back", () => {
    const start = createGridState(structure, [order1], "all");
    const without = run(start, { do: "setData", structure, data: [] });
    const back = run(without.state, { do: "setData", structure, data: [order1] });

    const order = rootRow(back.state)!;
    expect(order.detailsExpanded).toBe(true);
    expect(select(back.state, topics.row(order.details[0], lineId))?.detailsExpanded).toBe(true);
  });
});
