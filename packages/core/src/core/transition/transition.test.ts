import { describe, expect, it } from "vitest";
import { select, topics } from "../../selectors";
import type { GridEffect, EffectResult, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import {
  childPath,
  createEntityRowId,
  createRowId,
  rootPath,
  type DetailsDefaultExpanded,
  type LevelPath,
  type LevelId,
  type RowKey,
  type RowNode,
} from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridState,
  type GridStructure,
  type GridTransition,
} from "./index";

const structure: GridStructure = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: ["lots"] },
    lots: { columns: [{ id: "lot" }], childLevels: [] },
  },
};

const order1: RowNode = { rowKey: "1", levelName: "orders", values: { customer: "Northwind" } };
const order2: RowNode = { rowKey: "2", levelName: "orders", values: { customer: "Contoso" } };
const total: RowNode = { rowKey: "total", levelName: "orders", values: {}, kind: "summary" };
const line: RowNode = { rowKey: "a", levelName: "lines", values: { sku: "BEAN" } };

const orders = rootPath("orders");
const lines = childPath(orders, "1", "lines");
const order1Id = createEntityRowId(orders, "1");
const order2Id = createEntityRowId(orders, "2");
const lineId = createEntityRowId(lines, "a");

const ROOT = select(createGridState(structure, "none"), topics.grid()).rootLevelId;
const anyTime = { elapsedMs: 0, rowKeys: [] };

const run = (state: GridState, command: GridCommand) => transition(state, { kind: "command", command, ...anyTime });
const report = (state: GridState, ticket: Ticket, result: EffectResult) =>
  transition(state, { kind: "result", ticket, result, ...anyTime });

function effectsOf(state: GridState): GridEffect[] {
  const effects: GridEffect[] = [];
  state.effects.forEach((effect) => effects.push(effect));
  return effects;
}
const kindsOf = (state: GridState) => effectsOf(state).map((effect) => effect.kind).sort();
/** The ticket of the one effect of this kind that is out for a level, or undefined when there is none. */
function ticketOf(state: GridState, kind: "dataSourceLevel" | "fetch", levelId: LevelId): Ticket | undefined {
  const tickets: Ticket[] = [];
  state.effects.forEach((effect, ticket) => {
    if (effect.kind === kind && effect.levelId === levelId) tickets.push(ticket);
  });
  expect(tickets.length).toBeLessThanOrEqual(1);
  return tickets[0];
}

/** Has the data source give the `DataSourceLevel` of every level that has just opened, as one does at once. */
function dataSourceLevelsReceived(made: GridTransition): GridTransition {
  return OpenLevels.ids(made.state.openLevels).reduce((so, levelId) => {
    const { state } = report(so.state, ticketOf(so.state, "dataSourceLevel", levelId)!, { kind: "dataSourceLevelReceived" });
    return { ...so, state };
  }, made);
}
const started = (defaultDetailsExpanded: DetailsDefaultExpanded) => {
  const start = createGridState(structure, defaultDetailsExpanded);
  return report(start, ticketOf(start, "dataSourceLevel", ROOT)!, { kind: "dataSourceLevelReceived" }).state;
};
/** Answers the fetch that is out for a level, as a data source would. */
const answer = (state: GridState, levelId: LevelId, nodes: unknown) =>
  dataSourceLevelsReceived(report(state, ticketOf(state, "fetch", levelId)!, { kind: "rowsFetched", nodes }));
const fail = (state: GridState, levelId: LevelId, error: unknown) =>
  report(state, ticketOf(state, "fetch", levelId)!, { kind: "failed", error });
const changeOutside = (state: GridState, path: LevelPath, changedUnder?: readonly RowKey[] | "all") =>
  report(state, "outsideChanges", { kind: "rowsChangedOutside", change: { path, changedUnder } });
const refetch = (state: GridState, levelId: LevelId) => run(state, { do: "refetch", levelId }).state;

/** A grid whose root level has loaded `nodes`. Levels under its rows are still loading. */
const gridWith = (nodes: readonly RowNode[], defaultDetailsExpanded: DetailsDefaultExpanded): GridState =>
  answer(started(defaultDetailsExpanded), ROOT, nodes).state;
const rootRow = (state: GridState, rowId = order1Id) => select(state, topics.row(ROOT, rowId));
const linesOf = (state: GridState, rowId = order1Id) => rootRow(state, rowId)!.details[0].id;
const levelView = (state: GridState, levelId = ROOT) => select(state, topics.level(levelId));
const openLevels = (state: GridState) => OpenLevels.ids(state.openLevels).length;
const show = (state: GridState, expanded: boolean, rowId = order1Id) =>
  dataSourceLevelsReceived(run(state, { do: "setDetailsExpanded", levelId: ROOT, rowId, expanded }));

describe("loading a level", () => {
  it("asks the data source for the root level, then for its rows, and shows them when they come", () => {
    const start = createGridState(structure, "none");
    expect(levelView(start)).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(kindsOf(start)).toEqual(["dataSourceLevel", "outsideChanges"]);
    expect(effectsOf(start)).toContainEqual(expect.objectContaining({ kind: "dataSourceLevel", levelId: ROOT, path: orders }));

    const asked = started("none");
    expect(levelView(asked)).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(kindsOf(asked)).toEqual(["dataSourceLevel", "fetch", "outsideChanges"]);

    const loaded = answer(asked, ROOT, [order1, order2]);
    expect(loaded.notices).toEqual([]);
    expect(levelView(loaded.state)).toMatchObject({ status: "ready", rowCount: 2 });
    expect(kindsOf(loaded.state)).toEqual(["dataSourceLevel", "outsideChanges"]);
  });

  it("is ready with no rows when there are none", () => {
    expect(levelView(gridWith([], "all"))).toMatchObject({ status: "ready", rowCount: 0 });
  });

  it("shows an error when the data source cannot give the level, and asks it again when the level is fetched again", () => {
    const start = createGridState(structure, "none");
    const ticket = ticketOf(start, "dataSourceLevel", ROOT)!;
    const error = new Error("no such table");
    const failed = report(start, ticket, { kind: "failed", error });
    expect(levelView(failed.state)).toMatchObject({ status: "initialError", error });
    expect(failed.notices).toEqual([{ kind: "loadFailed", error }]);
    expect(failed.invalidation).toContainEqual(topics.level(ROOT));

    for (const again of [refetch(failed.state, ROOT), changeOutside(failed.state, orders).state]) {
      expect(levelView(again)).toMatchObject({ status: "initialLoading", error: undefined });
      const next = ticketOf(again, "dataSourceLevel", ROOT)!;
      expect(next).not.toBe(ticket);
      const { state } = report(again, next, { kind: "dataSourceLevelReceived" });
      expect(levelView(answer(state, ROOT, [order1]).state)).toMatchObject({ status: "ready", rowCount: 1 });
    }
  });

  it("shows an error and tells the host when the first fetch fails, and loads when it is fetched again", () => {
    const start = started("none");
    const error = new Error("503");
    const failed = fail(start, ROOT, error);
    expect(levelView(failed.state)).toMatchObject({ status: "initialError", error });
    expect(failed.notices).toEqual([{ kind: "loadFailed", error }]);

    const again = refetch(failed.state, ROOT);
    expect(levelView(again)).toMatchObject({ status: "initialLoading", error: undefined });
    expect(levelView(answer(again, ROOT, [order1]).state)).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("keeps its rows, and the levels under them, while it is fetched again and when that fails", () => {
    const start = gridWith([order1], "all");
    const refreshing = refetch(start, ROOT);
    expect(levelView(refreshing)).toMatchObject({ status: "refreshing", rowCount: 1 });

    const failed = fail(refreshing, ROOT, "timed out");
    expect(levelView(failed.state)).toMatchObject({ status: "refreshError", rowCount: 1 });
    expect(levelView(failed.state)?.error?.cause).toBe("timed out");
    expect(rootRow(failed.state)).toEqual(rootRow(start));
  });

  it("takes only the answer to its latest fetch", () => {
    const start = started("none");
    const first = ticketOf(start, "fetch", ROOT)!;
    const again = refetch(start, ROOT);

    const late: EffectResult[] = [
      { kind: "rowsFetched", nodes: [order1] },
      { kind: "failed", error: new Error("late") },
    ];
    for (const result of late) {
      const made = report(again, first, result);
      expect(made.state).toBe(again);
      expect(made.notices).toEqual([]);
    }
    expect(rootRow(answer(again, ROOT, [order2]).state, order2Id)).toBeDefined();
  });

  it("is fetched again when the data source says its rows changed, at any depth, and nothing else is", () => {
    const start = gridWith([order1, order2], "all");
    const loaded = answer(start, linesOf(start), [line]).state;

    const told = changeOutside(loaded, lines);
    expect(levelView(told.state, linesOf(loaded))?.status).toBe("refreshing");
    expect(levelView(told.state)?.status).toBe("ready");

    for (const path of [childPath(orders, "9", "lines"), rootPath("people"), childPath(lines, "a", "nowhere")]) {
      expect(changeOutside(loaded, path).state).toBe(loaded);
    }
  });

  it("fetches again what is open under the rows that have other child-level lists, at any depth, and nothing under the others", () => {
    const start = gridWith([order1, order2], "all");
    const linesOf1 = linesOf(start);
    const linesOf2 = linesOf(start, order2Id);
    const withLines = answer(answer(start, linesOf1, [line]).state, linesOf2, []).state;
    const lotsOfLine = select(withLines, topics.row(linesOf1, lineId))!.details[0].id;
    const loaded = answer(withLines, lotsOfLine, []).state;

    const refetched = (path: LevelPath, changedUnder?: readonly RowKey[] | "all") => {
      const { state } = changeOutside(loaded, path, changedUnder);
      return OpenLevels.ids(state.openLevels).filter((levelId) => levelView(state, levelId)!.status === "refreshing").sort();
    };
    expect(refetched(orders)).toEqual([ROOT]);
    expect(refetched(orders, ["1", "9"])).toEqual([ROOT, linesOf1, lotsOfLine].sort());
    expect(refetched(orders, ["2"])).toEqual([ROOT, linesOf2]);
    expect(refetched(orders, "all")).toEqual([ROOT, linesOf1, linesOf2, lotsOfLine].sort());
    expect(refetched(lines, ["a"])).toEqual([linesOf1, lotsOfLine].sort());
  });

  it("shows the rows of a fetch that was out when they changed, and then fetches them once more", () => {
    const start = started("none");
    const ticket = ticketOf(start, "fetch", ROOT);
    const changed = changeOutside(changeOutside(start, orders).state, orders).state;
    expect(ticketOf(changed, "fetch", ROOT)).toBe(ticket);

    const first = answer(changed, ROOT, [order1]).state;
    expect(levelView(first)).toMatchObject({ status: "refreshing", rowCount: 1 });
    const second = answer(first, ROOT, [order1, order2]).state;
    expect(levelView(second)).toMatchObject({ status: "ready", rowCount: 2 });
    expect(ticketOf(second, "fetch", ROOT)).toBeUndefined();
  });

  it("tells the host when that fetch fails, and still fetches once more", () => {
    const start = started("none");
    const error = new Error("503");
    const failed = fail(changeOutside(start, orders).state, ROOT, error);
    expect(failed.notices).toEqual([{ kind: "loadFailed", error }]);
    expect(levelView(failed.state)).toMatchObject({ status: "initialLoading", error: undefined });
    expect(levelView(answer(failed.state, ROOT, [order1]).state)).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("tells the host when the data source cannot be listened to, and goes on", () => {
    const start = started("none");
    const error = new Error("no socket");
    const made = report(start, "outsideChanges", { kind: "failed", error });
    expect(made.notices).toEqual([{ kind: "hostError", error }]);
    expect(levelView(answer(made.state, ROOT, [order1]).state)?.status).toBe("ready");
  });
});

describe("expanding rows", () => {
  it("starts with every row, no row, or the named rows expanded", () => {
    const expanded = (defaultDetailsExpanded: "all" | "none" | string[]) => {
      const state = gridWith([order1, order2], defaultDetailsExpanded);
      return [order1Id, order2Id].map((rowId) => rootRow(state, rowId)?.isDetailsExpanded);
    };
    expect(expanded("all")).toEqual([true, true]);
    expect(expanded("none")).toEqual([false, false]);
    expect(expanded(["2"])).toEqual([false, true]);
  });

  it("opens a row's child level and asks for its rows, and reports no other row", () => {
    const start = gridWith([order1, order2], "none");
    const opened = show(start, true);
    expect(opened.reply).toEqual({ ok: true });
    expect(new Set(opened.invalidation)).toEqual(new Set([topics.row(ROOT, order1Id), topics.openLevels()]));

    const levelId = linesOf(opened.state);
    expect(levelView(opened.state, levelId)?.status).toBe("initialLoading");
    expect(effectsOf(opened.state)).toContainEqual(expect.objectContaining({ kind: "dataSourceLevel", levelId, path: lines }));

    const { state } = answer(opened.state, levelId, [line]);
    expect(ListedRows.refsBetween(select(state, topics.rowSequence(levelId))!, 0, Infinity).map((row) => row!.id)).toEqual([lineId]);
  });

  it("lets go of every level under a row that collapses, with the fetches out for them", () => {
    const start = gridWith([order1], "all");
    const levelId = linesOf(start);
    const loaded = answer(start, levelId, [line]).state;
    expect(openLevels(loaded)).toBe(3); // The root, the lines, and the lots, whose rows are still on their way.
    const lots = select(loaded, topics.row(levelId, lineId))!.details[0].id;
    const lotsFetch = ticketOf(loaded, "fetch", lots)!;

    const closed = show(loaded, false);
    expect(rootRow(closed.state)).toMatchObject({ isDetailsExpanded: false, details: [] });
    expect(openLevels(closed.state)).toBe(1);
    expect(kindsOf(closed.state)).toEqual(["dataSourceLevel", "outsideChanges"]);
    expect(report(closed.state, lotsFetch, { kind: "rowsFetched", nodes: [] }).state).toBe(closed.state);
  });

  it("fetches again when a row is expanded again, and expands the rows under it as they were", () => {
    const start = gridWith([order1], "all");
    const loaded = answer(start, linesOf(start), [line]).state;
    const opened = show(show(loaded, false).state, true).state;
    const levelId = linesOf(opened);
    expect(levelId).not.toBe(linesOf(start));
    expect(select(answer(opened, levelId, [line]).state, topics.row(levelId, lineId))?.isDetailsExpanded).toBe(true);
  });

  it("changes nothing when the row is already as asked", () => {
    const state = gridWith([order1], "all");
    const made = show(state, true);
    expect(made.reply).toEqual({ ok: true });
    expect(made.state).toBe(state);
    expect(made.invalidation).toEqual([]);
  });

  it("refuses a level or a row that is gone or that never expands, and leaves the state alone", () => {
    const state = gridWith([order1, total], "all");
    const levelId = ROOT;
    const refusals: [GridCommand, string][] = [
      [{ do: "setDetailsExpanded", levelId, rowId: order2Id, expanded: true }, "noSuchRow"],
      [
        { do: "setDetailsExpanded", levelId, rowId: createRowId(orders, "summary", "total"), expanded: true },
        "notExpandable",
      ],
      [{ do: "setDetailsExpanded", levelId: 99, rowId: order1Id, expanded: true }, "noSuchLevel"],
      [{ do: "refetch", levelId: 99 }, "noSuchLevel"],
    ];
    for (const [command, why] of refusals) {
      const made = run(state, command);
      expect(made).toEqual({ state, invalidation: [], notices: [], reply: { ok: false, refusal: { why } } });
      expect(made.state).toBe(state);
    }
  });
});

describe("rows that are fetched again", () => {
  const again = (state: GridState, nodes: unknown) => answer(refetch(state, ROOT), ROOT, nodes);

  it("stay as the user left them, and new rows get the default", () => {
    const start = show(gridWith([order1], ["2"]), true).state;
    const { state } = again(start, [order2, { ...order1, values: { customer: "Renamed" } }]);

    expect(ListedRows.refsBetween(select(state, topics.rowSequence(ROOT))!, 0, Infinity).map((row) => row!.id)).toEqual([order2Id, order1Id]);
    expect(rootRow(state)).toMatchObject({ isDetailsExpanded: true, row: { values: { customer: "Renamed" } } });
    expect(rootRow(state, order2Id)?.isDetailsExpanded).toBe(true);
  });

  it("keep their levels, and the rows in them, whether or not their values changed", () => {
    const start = gridWith([order1, order2], "all");
    const levelId = linesOf(start);
    const loaded = answer(start, levelId, [line]).state;
    const renamed = { ...order1, values: { customer: "Renamed" } };
    const { state } = again(loaded, [renamed, order2]);

    expect(rootRow(state)!.details).toBe(rootRow(loaded)!.details);
    expect(select(state, topics.listedRows(levelId))).toBe(select(loaded, topics.listedRows(levelId)));
    expect(rootRow(state)!.row.values.customer).toBe("Renamed");
    expect(rootRow(state, order2Id)!.row).toBe(rootRow(loaded, order2Id)!.row);
    // A value changed and the order did not, so `topics.listedRows` changes while `topics.rowSequence` stays the same.
    expect(select(state, topics.listedRows(ROOT))).not.toBe(select(loaded, topics.listedRows(ROOT)));
    expect(select(state, topics.rowSequence(ROOT))).toBe(select(loaded, topics.rowSequence(ROOT)));
    expect(select(state, topics.openLevels())).toEqual(select(loaded, topics.openLevels()));

    // An unchanged answer leaves both views the same object.
    const same = again(state, [renamed, order2]).state;
    expect(select(same, topics.listedRows(ROOT))).toBe(select(state, topics.listedRows(ROOT)));
    expect(select(same, topics.rowSequence(ROOT))).toBe(select(state, topics.rowSequence(ROOT)));
  });

  it("end the levels under a row that is gone, and open them as they were when it comes back", () => {
    const start = show(gridWith([order1], "none"), true).state;
    const levelId = linesOf(start);
    const without = again(start, [order2]);
    expect(levelView(without.state, levelId)).toBeUndefined();
    expect(openLevels(without.state)).toBe(1);
    expect(without.invalidation).toContainEqual(topics.openLevels());
    expect(select(without.state, topics.openLevels())).not.toEqual(select(start, topics.openLevels()));

    expect(rootRow(again(without.state, [order1]).state)).toMatchObject({ isDetailsExpanded: true });
  });

  it("end the levels under a row that became a kind that never expands", () => {
    const start = gridWith([order1], "all");
    const { state } = again(start, [{ ...order1, kind: "summary" }]);
    expect(openLevels(state)).toBe(1);
  });
});

describe("rows the grid cannot show", () => {
  const good = { rowKey: "1", values: {} };

  it.each<[what: string, nodes: unknown, message: RegExp]>([
    ["no list at all", null, /^orders: expected a list/],
    ["an object in place of the list", { rows: [] }, /^orders: expected a list/],
    ["a null row", [good, null], /^orders\[1\]: expected a row, got null/],
    ["a hole in the list", new Array(1), /^orders\[0\]: expected a row/],
    ["an empty rowKey", [{ ...good, rowKey: "" }], /^orders\[0\]: rowKey/],
    ["a number as rowKey", [{ ...good, rowKey: 7 }], /^orders\[0\]: rowKey .* got 7/],
    ["a kind only the grid makes", [{ ...good, kind: "draft" }], /^orders\[0\] \(rowKey "1"\): unknown kind "draft"/],
    ["no values", [{ rowKey: "1" }], /^orders\[0\] \(rowKey "1"\): values/],
    ["a list as childLevels", [{ ...good, childLevels: [line] }], /^orders\[0\] \(rowKey "1"\): childLevels .* got a list/],
    ["the same rowKey twice", [good, order2, { ...good }], /^orders\[2\] \(rowKey "1"\): orders\[0\] already/],
    [
      "a summary row with the rowKey of a record after it",
      [{ ...good, kind: "summary" }, good],
      /^orders\[1\] \(rowKey "1"\): orders\[0\] already/,
    ],
  ])("fail the load for %s, say where it is, and leave the rows that were there", (_what, nodes, message) => {
    const start = gridWith([order1, order2], "all");
    const made = answer(refetch(start, ROOT), ROOT, nodes);
    expect(select(made.state, topics.listedRows(ROOT))).toBe(select(start, topics.listedRows(ROOT)));
    expect(openLevels(made.state)).toBe(openLevels(start));
    expect(levelView(made.state)?.status).toBe("refreshError");
    expect(made.notices).toEqual([{ kind: "loadFailed", error: levelView(made.state)!.error }]);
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
    expect(select(ended.state, topics.listedRows(ROOT))).toBeUndefined();
    expect(effectsOf(ended.state)).toEqual([]);

    const later: GridCommand[] = [
      { do: "refetch", levelId: ROOT },
      { do: "setDetailsExpanded", levelId: ROOT, rowId: order1Id, expanded: false },
      { do: "dispose" },
    ];
    for (const command of later) {
      const made = run(ended.state, command);
      expect(made.state).toBe(ended.state);
      expect(made.reply).toEqual({ ok: false, refusal: { why: "disposed" } });
    }
    const late = ticketOf(start, "fetch", linesOf(start))!;
    expect(report(ended.state, late, { kind: "rowsFetched", nodes: [line] }).state).toBe(ended.state);
  });
});
