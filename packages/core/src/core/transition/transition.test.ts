import { describe, expect, it } from "vitest";
import { Invalidation, select, topics, type LevelId } from "../../selectors";
import { childPath, makeEntityRowId, makeRowId, rootPath, type DefaultExpanded, type TreeNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridEffect,
  type GridResult,
  type GridState,
  type GridStructure,
} from "./index";

const structure: GridStructure = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: ["lots"] },
    lots: { columns: [{ id: "lot" }], childLevels: [] },
  },
};

const order1: TreeNode = { rowKey: "1", levelName: "orders", columns: { customer: "Northwind" } };
const order2: TreeNode = { rowKey: "2", levelName: "orders", columns: { customer: "Contoso" } };
const total: TreeNode = { rowKey: "total", levelName: "orders", columns: {}, kind: "summary" };
const line: TreeNode = { rowKey: "a", levelName: "lines", columns: { sku: "BEAN" } };

const orders = rootPath("orders");
const lines = childPath(orders, "1", "lines");
const order1Id = makeEntityRowId(orders, "1");
const order2Id = makeEntityRowId(orders, "2");
const lineId = makeEntityRowId(lines, "a");

const run = (state: GridState, command: GridCommand) => transition(state, { kind: "command", command });
const finish = (state: GridState, result: GridResult) => transition(state, { kind: "result", result });

function effectsOf(state: GridState): GridEffect[] {
  const effects: GridEffect[] = [];
  state.effects.forEach((effect) => effects.push(effect));
  return effects;
}
function fetchOut(state: GridState, level: LevelId): Extract<GridEffect, { kind: "fetch" }> {
  const fetches = effectsOf(state).flatMap((effect) => (effect.kind === "fetch" && effect.level === level ? [effect] : []));
  expect(fetches).toHaveLength(1);
  return fetches[0];
}
/** Answers the fetch that is out for a level, as an adapter would. */
const answer = (state: GridState, level: LevelId, nodes: unknown) =>
  finish(state, { kind: "rowsFetched", level, stamp: fetchOut(state, level).stamp, nodes });
const fail = (state: GridState, level: LevelId, error: unknown) =>
  finish(state, { kind: "fetchFailed", level, stamp: fetchOut(state, level).stamp, error });
const refetch = (state: GridState, level: LevelId) => run(state, { do: "refetch", level }).state;

/** A grid whose root level has loaded `nodes`. Levels under its rows are still loading. */
function gridWith(nodes: readonly TreeNode[], defaultExpanded: DefaultExpanded): GridState {
  const start = createGridState(structure, defaultExpanded);
  return answer(start, start.rootLevel, nodes).state;
}
const rootRow = (state: GridState, row = order1Id) => select(state, topics.row(state.rootLevel, row));
const linesOf = (state: GridState, row = order1Id) => rootRow(state, row)!.details[0].id;
const levelView = (state: GridState, level = state.rootLevel) => select(state, topics.level(level));
const show = (state: GridState, expanded: boolean, row = order1Id) =>
  run(state, { do: "setDetailsExpanded", level: state.rootLevel, row, expanded });

describe("loading a level", () => {
  it("starts by asking for the root level's rows, and shows them when they come", () => {
    const start = createGridState(structure, "none");
    expect(levelView(start)).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(effectsOf(start)).toEqual(
      expect.arrayContaining([
        { kind: "outsideChanges" },
        { kind: "level", level: start.rootLevel, path: orders },
        { kind: "fetch", level: start.rootLevel, stamp: expect.any(Number) },
      ]),
    );

    const loaded = answer(start, start.rootLevel, [order1, order2]);
    expect(loaded.notices ?? []).toEqual([]);
    expect(levelView(loaded.state)).toMatchObject({ status: "ready", rowCount: 2, totalCount: 2 });
    expect(effectsOf(loaded.state).map((effect) => effect.kind).sort()).toEqual(["level", "outsideChanges"]);
  });

  it("is ready with no rows when there are none", () => {
    expect(levelView(gridWith([], "all"))).toMatchObject({ status: "ready", rowCount: 0, totalCount: 0 });
  });

  it("shows an error and tells the host when the first fetch fails, and loads when it is fetched again", () => {
    const start = createGridState(structure, "none");
    const error = new Error("503");
    const failed = fail(start, start.rootLevel, error);
    expect(levelView(failed.state)).toMatchObject({ status: "initialError", error });
    expect(failed.notices).toEqual([{ notice: "loadFailed", error }]);

    const again = refetch(failed.state, start.rootLevel);
    expect(levelView(again)).toMatchObject({ status: "initialLoading", error: undefined });
    expect(levelView(answer(again, start.rootLevel, [order1]).state)).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("keeps its rows, and the levels under them, while it is fetched again and when that fails", () => {
    const start = gridWith([order1], "all");
    const refreshing = refetch(start, start.rootLevel);
    expect(levelView(refreshing)).toMatchObject({ status: "refreshing", rowCount: 1 });

    const failed = fail(refreshing, start.rootLevel, "timed out");
    expect(levelView(failed.state)).toMatchObject({ status: "refreshError", rowCount: 1 });
    expect(levelView(failed.state)?.error?.cause).toBe("timed out");
    expect(rootRow(failed.state)).toEqual(rootRow(start));
  });

  it("takes only the answer to its latest fetch", () => {
    const start = createGridState(structure, "none");
    const first = fetchOut(start, start.rootLevel);
    const again = refetch(start, start.rootLevel);

    const late: GridResult[] = [
      { kind: "rowsFetched", level: first.level, stamp: first.stamp, nodes: [order1] },
      { kind: "fetchFailed", level: first.level, stamp: first.stamp, error: new Error("late") },
    ];
    for (const result of late) expect(finish(again, result).state).toBe(again);
    expect(rootRow(answer(again, start.rootLevel, [order2]).state, order2Id)).toBeDefined();
  });

  it("is fetched again when the adapter says its rows changed, at any depth, and nothing else is", () => {
    const start = gridWith([order1, order2], "all");
    const loaded = answer(start, linesOf(start), [line]).state;

    const told = finish(loaded, { kind: "rowsChangedOutside", path: lines });
    expect(levelView(told.state, linesOf(loaded))?.status).toBe("refreshing");
    expect(levelView(told.state)?.status).toBe("ready");

    for (const path of [childPath(orders, "9", "lines"), rootPath("people"), childPath(lines, "a", "nowhere")]) {
      expect(finish(loaded, { kind: "rowsChangedOutside", path }).state).toBe(loaded);
    }
  });
});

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

  it("opens a row's child level and asks for its rows, and reports no other row", () => {
    const start = gridWith([order1, order2], "none");
    const opened = show(start, true);
    expect(opened.reply).toEqual({ ok: true });
    expect(opened.topics.scopes).toEqual([topics.row(start.rootLevel, order1Id), topics.levels()]);

    const level = linesOf(opened.state);
    expect(levelView(opened.state, level)?.status).toBe("initialLoading");
    expect(effectsOf(opened.state)).toContainEqual({ kind: "level", level, path: lines });

    const { state } = answer(opened.state, level, [line]);
    expect(select(state, topics.sequence(level))?.rows.map((row) => row.id)).toEqual([lineId]);
  });

  it("lets go of every level under a row that collapses, with the fetches out for them", () => {
    const start = gridWith([order1], "all");
    const level = linesOf(start);
    const loaded = answer(start, level, [line]).state;
    expect(loaded.levels.size).toBe(3); // The root, the lines, and the lots, whose rows are still on their way.
    const lots = select(loaded, topics.row(level, lineId))!.details[0].id;
    const lotsFetch = fetchOut(loaded, lots);

    const closed = show(loaded, false);
    expect(rootRow(closed.state)).toMatchObject({ detailsExpanded: false, details: [] });
    expect(closed.state.levels.size).toBe(1);
    expect(effectsOf(closed.state).map((effect) => effect.kind).sort()).toEqual(["level", "outsideChanges"]);
    expect(finish(closed.state, { ...lotsFetch, kind: "rowsFetched", nodes: [] }).state).toBe(closed.state);
  });

  it("fetches again when a row is expanded again, and expands the rows under it as they were", () => {
    const start = gridWith([order1], "all");
    const loaded = answer(start, linesOf(start), [line]).state;
    const opened = show(show(loaded, false).state, true).state;
    const level = linesOf(opened);
    expect(level).not.toBe(linesOf(start));
    expect(select(answer(opened, level, [line]).state, topics.row(level, lineId))?.detailsExpanded).toBe(true);
  });

  it("changes nothing when the row is already as asked", () => {
    const state = gridWith([order1], "all");
    const made = show(state, true);
    expect(made.reply).toEqual({ ok: true });
    expect(made.state).toBe(state);
    expect(made.topics.scopes).toEqual([]);
  });

  it("refuses a level or a row that is gone or that never expands, and leaves the state alone", () => {
    const state = gridWith([order1, total], "all");
    const level = state.rootLevel;
    const refusals: [GridCommand, string][] = [
      [{ do: "setDetailsExpanded", level, row: order2Id, expanded: true }, "noSuchRow"],
      [{ do: "setDetailsExpanded", level, row: makeRowId(orders, "summary", "total"), expanded: true }, "notExpandable"],
      [{ do: "setDetailsExpanded", level: 99, row: order1Id, expanded: true }, "noSuchLevel"],
      [{ do: "refetch", level: 99 }, "noSuchLevel"],
    ];
    for (const [command, why] of refusals) {
      const made = run(state, command);
      expect(made).toEqual({ state, topics: Invalidation.none, reply: { ok: false, refusal: { why } } });
      expect(made.state).toBe(state);
    }
  });
});

describe("rows that are fetched again", () => {
  const again = (state: GridState, nodes: unknown) => answer(refetch(state, state.rootLevel), state.rootLevel, nodes);

  it("stay as the user left them, and new rows get the default", () => {
    const start = show(gridWith([order1], ["2"]), true).state;
    const { state } = again(start, [order2, { ...order1, columns: { customer: "Renamed" } }]);

    expect(select(state, topics.sequence(state.rootLevel))?.rows.map((row) => row.id)).toEqual([order2Id, order1Id]);
    expect(rootRow(state)).toMatchObject({ detailsExpanded: true, row: { columns: { customer: "Renamed" } } });
    expect(rootRow(state, order2Id)?.detailsExpanded).toBe(true);
  });

  it("keep their levels, and the rows in them, whether or not their values changed", () => {
    const start = gridWith([order1, order2], "all");
    const level = linesOf(start);
    const loaded = answer(start, level, [line]).state;
    const { state } = again(loaded, [{ ...order1, columns: { customer: "Renamed" } }, order2]);

    expect(rootRow(state)!.details).toBe(rootRow(loaded)!.details);
    expect(select(state, topics.rows(level))).toBe(select(loaded, topics.rows(level)));
    expect(rootRow(state)!.row.columns.customer).toBe("Renamed");
    expect(rootRow(state, order2Id)!.row).toBe(rootRow(loaded, order2Id)!.row);
    // A value changed and the order did not, so the list of rows is not drawn again.
    expect(select(state, topics.sequence(state.rootLevel))).toBe(select(loaded, topics.sequence(loaded.rootLevel)));
    expect(select(state, topics.levels())).toEqual(select(loaded, topics.levels()));
  });

  it("end the levels under a row that is gone, and open them as they were when it comes back", () => {
    const start = show(gridWith([order1], "none"), true).state;
    const level = linesOf(start);
    const without = again(start, [order2]);
    expect(levelView(without.state, level)).toBeUndefined();
    expect(without.state.levels.size).toBe(1);
    expect(without.topics.scopes).toContainEqual(topics.levels());
    expect(select(without.state, topics.levels())).not.toEqual(select(start, topics.levels()));

    expect(rootRow(again(without.state, [order1]).state)).toMatchObject({ detailsExpanded: true });
  });

  it("end the levels under a row that became a kind that never expands", () => {
    const start = gridWith([order1], "all");
    const { state } = again(start, [{ ...order1, kind: "summary" }]);
    expect(state.levels.size).toBe(1);
  });
});

describe("rows the grid cannot show", () => {
  const good = { rowKey: "1", columns: {} };

  it.each<[what: string, nodes: unknown, message: RegExp]>([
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
  ])("fail the load for %s, say where it is, and leave the rows that were there", (_what, nodes, message) => {
    const start = gridWith([order1, order2], "all");
    const made = answer(refetch(start, start.rootLevel), start.rootLevel, nodes);
    expect(select(made.state, topics.rows(start.rootLevel))).toBe(select(start, topics.rows(start.rootLevel)));
    expect(made.state.levels.size).toBe(start.levels.size);
    expect(levelView(made.state)?.status).toBe("refreshError");
    expect(made.notices).toEqual([{ notice: "loadFailed", error: levelView(made.state)!.error }]);
    expect(levelView(made.state)!.error!.message).toMatch(message);
  });

  it("fail only their own level, and the message says which row it is under", () => {
    const start = gridWith([order1], "all");
    const { state } = answer(start, linesOf(start), [line, line]);
    expect(levelView(state)?.status).toBe("ready");
    expect(levelView(state, linesOf(start))?.error?.message).toMatch(
      /^orders \(rowKey "1"\) > lines\[1\] \(rowKey "a"\): .*already/,
    );
  });
});

describe("disposing the grid", () => {
  it("lets go of every row and asks for nothing more, and refuses every later command", () => {
    const start = gridWith([order1, order2], "all");
    const ended = run(start, { do: "dispose" });
    expect(ended.reply).toEqual({ ok: true });
    expect(select(ended.state, topics.grid()).life).toBe("disposed");
    expect(select(ended.state, topics.rows(start.rootLevel))).toBeUndefined();
    expect(effectsOf(ended.state)).toEqual([]);

    const later: GridCommand[] = [
      { do: "refetch", level: start.rootLevel },
      { do: "setDetailsExpanded", level: start.rootLevel, row: order1Id, expanded: false },
      { do: "dispose" },
    ];
    for (const command of later) {
      const made = run(ended.state, command);
      expect(made.state).toBe(ended.state);
      expect(made.reply).toEqual({ ok: false, refusal: { why: "disposed" } });
    }
    expect(finish(ended.state, { ...fetchOut(start, linesOf(start)), kind: "rowsFetched", nodes: [line] }).state).toBe(
      ended.state,
    );
  });
});
