import { describe, expect, it } from "vitest";
import { Invalidation, select, topics } from "../../selectors";
import { childPath, makeEntityRowId, makeRowId, rootPath, type DefaultExpanded, type TreeNode } from "../shared";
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
function gridWith(data: readonly TreeNode[], defaultExpanded: DefaultExpanded): GridState {
  return run(createGridState(structure, defaultExpanded), { do: "setData", data }).state;
}
const rootRow = (state: GridState, row = order1Id) => select(state, topics.row(state.rootLevel, row));

describe("expanding rows", () => {
  it("starts with every row, no row, or the named rows expanded", () => {
    const expanded = (defaultExpanded: "all" | "none" | string[]) => {
      const state = gridWith([order1, order2], defaultExpanded);
      return [order1Id, order2Id].map((row) => rootRow(state, row)?.detailsExpanded);
    };
    expect(expanded("all")).toEqual([true, true]);
    expect(expanded("none")).toEqual([false, false]);
    expect(expanded(["2"])).toEqual([false, true]);
  });

  it("shows a row's child level when expanded, hides it when collapsed, and reports no other row", () => {
    const start = gridWith([order1, order2], "none");
    const show = (expanded: boolean): GridCommand => ({
      do: "setDetailsExpanded",
      level: start.rootLevel,
      row: order1Id,
      expanded,
    });

    const opened = run(start, show(true));
    expect(opened.reply).toEqual({ ok: true });
    expect(opened.topics.scopes).toEqual([topics.row(start.rootLevel, order1Id), topics.levels()]);
    const [linesLevel] = rootRow(opened.state)!.details;
    expect(select(opened.state, topics.sequence(linesLevel.id))?.rows.map((row) => row.id)).toEqual([lineId]);

    const closed = run(opened.state, show(false));
    expect(rootRow(closed.state)).toMatchObject({ detailsExpanded: false, details: [] });
  });

  it("does not read the rows under a collapsed row until it is expanded", () => {
    let reads = 0;
    const order: TreeNode = {
      ...order1,
      children: {
        get lines() {
          reads++;
          return [line];
        },
      },
    };
    const state = gridWith([order], "none");
    expect(reads).toBe(0);
    expect(rootRow(state)?.canExpandDetails).toBe(true);

    const opened = run(state, { do: "setDetailsExpanded", level: state.rootLevel, row: order1Id, expanded: true });
    expect(reads).toBe(1);
    expect(rootRow(opened.state)?.details).toHaveLength(1);
  });

  it("lets go of every level under a row that collapses, and opens them again as they were", () => {
    const start = gridWith([order1], "all");
    const show = (expanded: boolean): GridCommand => ({
      do: "setDetailsExpanded",
      level: start.rootLevel,
      row: order1Id,
      expanded,
    });
    const [linesLevel] = rootRow(start)!.details;
    const [lotsLevel] = select(start, topics.row(linesLevel.id, lineId))!.details;

    const closed = run(start, show(false));
    expect(select(closed.state, topics.rows(linesLevel.id))).toBeUndefined();
    expect(select(closed.state, topics.rows(lotsLevel.id))).toBeUndefined();
    expect(closed.state.levels.size).toBe(1);

    const opened = run(closed.state, show(true));
    const [reopened] = rootRow(opened.state)!.details;
    expect(select(opened.state, topics.row(reopened.id, lineId))?.detailsExpanded).toBe(true);
  });

  it("changes nothing when the row is already as asked", () => {
    const state = gridWith([order1], "all");
    const made = run(state, { do: "setDetailsExpanded", level: state.rootLevel, row: order1Id, expanded: true });
    expect(made.reply).toEqual({ ok: true });
    expect(made.state).toBe(state);
    expect(made.topics.scopes).toEqual([]);
  });

  it("refuses to expand a row that is gone or that never expands, and leaves the state alone", () => {
    const state = gridWith([order1, total], "all");
    const refusals = [
      { level: state.rootLevel, row: order2Id, why: "noSuchRow" },
      { level: state.rootLevel, row: makeRowId(orders, "summary", "total"), why: "notExpandable" },
      { level: 99, row: order1Id, why: "noSuchLevel" },
    ];
    for (const { level, row, why } of refusals) {
      const made = run(state, { do: "setDetailsExpanded", level, row, expanded: true });
      expect(made).toEqual({ state, topics: Invalidation.none, reply: { ok: false, refusal: { why } } });
      expect(made.state).toBe(state);
    }
  });
});

describe("replacing the data", () => {
  it("keeps each row as the user left it, and gives new rows the default", () => {
    const start = gridWith([order1], ["2"]);
    const opened = run(start, { do: "setDetailsExpanded", level: start.rootLevel, row: order1Id, expanded: true });
    const { state } = run(opened.state, {
      do: "setData",
      data: [order2, { ...order1, columns: { customer: "Renamed" } }],
    });

    expect(select(state, topics.sequence(state.rootLevel))?.rows.map((row) => row.id)).toEqual([order2Id, order1Id]);
    expect(rootRow(state)).toMatchObject({ detailsExpanded: true, row: { columns: { customer: "Renamed" } } });
    expect(rootRow(state, order2Id)?.detailsExpanded).toBe(true);
  });

  it("restores the expansion of a row, and of the rows under it, when it comes back", () => {
    const start = gridWith([order1], "none");
    const opened = run(start, { do: "setDetailsExpanded", level: start.rootLevel, row: order1Id, expanded: true });
    const [linesLevel] = rootRow(opened.state)!.details;
    const both = run(opened.state, { do: "setDetailsExpanded", level: linesLevel.id, row: lineId, expanded: true });
    const without = run(both.state, { do: "setData", data: [] });
    const back = run(without.state, { do: "setData", data: [order1] });

    const order = rootRow(back.state)!;
    expect(order.detailsExpanded).toBe(true);
    expect(select(back.state, topics.row(order.details[0].id, lineId))?.detailsExpanded).toBe(true);
  });
});

describe("rows given again as the same objects", () => {
  it("are the same rows afterwards, with the same levels under them at every depth", () => {
    const start = gridWith([order1, order2], "all");
    const [linesLevel] = rootRow(start)!.details;
    const [lotsLevel] = select(start, topics.row(linesLevel.id, lineId))!.details;
    const renamed = { ...order2, columns: { customer: "Renamed" } };
    const { state } = run(start, { do: "setData", data: [order1, renamed] });

    expect(rootRow(state)).toEqual(rootRow(start));
    expect(rootRow(state)!.row).toBe(rootRow(start)!.row);
    expect(rootRow(state)!.details).toBe(rootRow(start)!.details);
    for (const { id } of [linesLevel, lotsLevel]) {
      expect(select(state, topics.rows(id))).toBe(select(start, topics.rows(id)));
    }
    expect(select(state, topics.rows(lotsLevel.id))?.rows).toHaveLength(1);
    expect(rootRow(state, order2Id)!.row.columns.customer).toBe("Renamed");
    // A value changed and the order did not, so the list of rows is not drawn again.
    expect(select(state, topics.sequence(state.rootLevel))).toBe(select(start, topics.sequence(start.rootLevel)));
  });
});

describe("which levels are open", () => {
  const revision = (state: GridState) => select(state, topics.levels()).revision;

  it("ends the levels of a row that leaves the data, and says the open levels changed", () => {
    const start = gridWith([order1, order2], "all");
    const [linesLevel] = rootRow(start)!.details;
    const made = run(start, { do: "setData", data: [order2] });

    expect(select(made.state, topics.rows(linesLevel.id))).toBeUndefined();
    expect(made.state.levels.size).toBe(2); // The root, and the lines of the order that stayed.
    expect(made.topics.scopes).toContainEqual(topics.levels());
    expect(revision(made.state)).toBeGreaterThan(revision(start));
  });

  it("says so when a row is expanded or collapsed, and not when only values change", () => {
    const start = gridWith([order1], "all");
    const show = (expanded: boolean): GridCommand => ({
      do: "setDetailsExpanded",
      level: start.rootLevel,
      row: order1Id,
      expanded,
    });
    const closed = run(start, show(false));
    const opened = run(closed.state, show(true));
    expect(revision(closed.state)).toBeGreaterThan(revision(start));
    expect(revision(opened.state)).toBeGreaterThan(revision(closed.state));

    const renamed = run(start, { do: "setData", data: [{ ...order1, columns: { customer: "Renamed" } }] });
    expect(revision(renamed.state)).toBe(revision(start));
  });

  it("reports no change at all for a new list of the same rows", () => {
    const start = gridWith([order1, order2], "all");
    const made = run(start, { do: "setData", data: [order1, order2] });
    expect(made.reply).toEqual({ ok: true });
    expect(made.topics.scopes).toEqual([]);
    expect(select(made.state, topics.rows(start.rootLevel))).toBe(select(start, topics.rows(start.rootLevel)));
  });
});

describe("data the grid cannot show", () => {
  const good = { rowKey: "1", columns: {} };
  const under = (lines: unknown) => [{ ...good, children: { lines } }];

  it.each<[what: string, data: unknown, message: RegExp]>([
    ["no list at all", null, /^orders: expected a list/],
    ["an object in place of the list", { rows: [] }, /^orders: expected a list/],
    ["a null row", [good, null], /^orders\[1\]: expected a row, got null/],
    ["a hole in the list", new Array(1), /^orders\[0\]: expected a row/],
    ["an empty rowKey", [{ ...good, rowKey: "" }], /^orders\[0\]: rowKey/],
    ["a number as rowKey", [{ ...good, rowKey: 7 }], /^orders\[0\]: rowKey .* got 7/],
    ["a kind only the grid makes", [{ ...good, kind: "draft" }], /^orders\[0\] \(rowKey "1"\): unknown kind "draft"/],
    ["no columns", [{ rowKey: "1" }], /^orders\[0\] \(rowKey "1"\): columns/],
    ["a list as children", [{ ...good, children: [line] }], /^orders\[0\] \(rowKey "1"\): children .* got a list/],
    ["the same rowKey twice", [good, order2, { ...good }], /^orders\[2\] \(rowKey "1"\): orders\[0\] already/],
    [
      "a summary row with the rowKey of a record after it",
      [{ ...good, kind: "summary" }, good],
      /^orders\[1\] \(rowKey "1"\): orders\[0\] already/,
    ],
    ["a child list that is not one", under("a"), /^orders \(rowKey "1"\) > lines: expected a list/],
    ["a bad row deeper down", under([line, line]), /^orders \(rowKey "1"\) > lines\[1\] \(rowKey "a"\): .*already/],
  ])("refuses %s, says where it is, and returns the same state", (_what, data, message) => {
    const state = gridWith([order1], "all");
    const made = run(state, { do: "setData", data: data as readonly TreeNode[] });
    expect(made.state).toBe(state);
    expect(made.topics.scopes).toEqual([]);
    expect(made.reply).toEqual({ ok: false, refusal: { why: "badData", message: expect.stringMatching(message) } });
  });

  it("finds bad rows under a collapsed row when it is expanded, and leaves it collapsed", () => {
    const state = gridWith(under([null]) as unknown as readonly TreeNode[], "none");
    expect(rootRow(state)).toBeDefined();

    const made = run(state, { do: "setDetailsExpanded", level: state.rootLevel, row: order1Id, expanded: true });
    expect(made.state).toBe(state);
    expect(made.topics.scopes).toEqual([]);
    expect(made.reply).toEqual({
      ok: false,
      refusal: { why: "badData", message: 'orders (rowKey "1") > lines[0]: expected a row, got null' },
    });
  });

  it("refuses a new row with the rowKey of one that was already there", () => {
    const state = gridWith([order1, order2], "all");
    const made = run(state, { do: "setData", data: [order1, order2, { ...order1 }] });
    expect(made.state).toBe(state);
    expect(made.reply).toMatchObject({ ok: false, refusal: { why: "badData" } });
  });

  it("accepts one child row given without a list, and the same rowKey on different levels", () => {
    const state = gridWith([{ ...order1, children: { lines: { ...line, rowKey: "1" } } }], "all");
    const [linesLevel] = rootRow(state)!.details;
    expect(select(state, topics.level(linesLevel.id))?.rowCount).toBe(1);
  });
});

describe("disposing the grid", () => {
  it("lets go of every row, and refuses every later command", () => {
    const start = gridWith([order1, order2], "all");
    const ended = run(start, { do: "dispose" });
    expect(ended.reply).toEqual({ ok: true });
    expect(select(ended.state, topics.grid()).life).toBe("disposed");
    expect(select(ended.state, topics.rows(start.rootLevel))).toBeUndefined();

    const later: GridCommand[] = [
      { do: "setData", data: [order2] },
      { do: "setDetailsExpanded", level: start.rootLevel, row: order1Id, expanded: false },
      { do: "dispose" },
    ];
    for (const command of later) {
      const made = run(ended.state, command);
      expect(made.state).toBe(ended.state);
      expect(made.reply).toEqual({ ok: false, refusal: { why: "disposed" } });
    }
  });
});
