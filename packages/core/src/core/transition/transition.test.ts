import { describe, expect, it } from "vitest";
import { isTopicCovered } from "../../../testing/covers";
import { READ_ONLY } from "../../../testing/source-abilities";
import { brokenRules } from "../../../testing/valid";
import { Invalidation, select, topicSets, topics } from "../../selectors";
import type { GridEffect, EffectResult, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { createDraftKey, LevelPath, RowId, type RowKey, type RowNode, type SomeRows } from "../shared";
import { createGridState, transition, type GridCommand, type GridState, type GridStructure } from "./index";

const structure: GridStructure = {
  rootLevelName: "orders",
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

const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "1", "lines");
const order1Id = RowId.createForEntity(orders, "1");
const order2Id = RowId.createForEntity(orders, "2");
const lineId = RowId.createForEntity(lines, "a");

const ROOT = orders;

const send = (state: GridState, command: GridCommand) => transition(state, { kind: "command", command });
const report = (state: GridState, ticket: Ticket, result: EffectResult) =>
  transition(state, { kind: "result", ticket, result });

function effectsOf(state: GridState): GridEffect[] {
  const effects: GridEffect[] = [];
  state.effects.forEach((effect) => effects.push(effect));
  return effects;
}
const kindsOf = (state: GridState) =>
  effectsOf(state)
    .map((effect) => effect.kind)
    .sort();
/** The ticket of the one fetch that is out for a level, or undefined when there is none. */
function ticketOf(state: GridState, path: LevelPath): Ticket | undefined {
  const tickets: Ticket[] = [];
  state.effects.forEach((effect, ticket) => {
    if (effect.kind === "fetch" && effect.path === path) tickets.push(ticket);
  });
  expect(tickets.length).toBeLessThanOrEqual(1);
  return tickets[0];
}

const started = (areDetailsExpandedByDefault: boolean) =>
  createGridState(structure, areDetailsExpandedByDefault, READ_ONLY);
/** Answers the fetch that is out for a level, as a data source would. */
const answer = (state: GridState, path: LevelPath, nodes: unknown) =>
  report(state, ticketOf(state, path)!, { kind: "rowsFetched", nodes });
const fail = (state: GridState, path: LevelPath, error: unknown) =>
  report(state, ticketOf(state, path)!, { kind: "rowsFetchFailed", error });
const changeOutside = (state: GridState, path: LevelPath, changedUnderRowKeys?: SomeRows<RowKey>) =>
  report(state, "outsideChanges", { kind: "rowsChangedOutside", change: { path, changedUnderRowKeys } });
const refetchWhenShown = (state: GridState, path: LevelPath) => send(state, { do: "refetchWhenShown", path }).state;

/** The state once a fetch is out for the promise that the reply names. */
function refetchImmediate(state: GridState, path: LevelPath) {
  const made = send(state, { do: "refetchImmediate", path });
  if (!made.reply.ok || made.reply.promiseId === undefined) throw new Error("the reply names no promise");
  return { state: made.state, promiseId: made.reply.promiseId };
}

/** A grid whose root level has loaded `nodes`. Levels under its rows are still loading. */
const createLoadedGrid = (nodes: readonly RowNode[], areDetailsExpandedByDefault: boolean): GridState =>
  answer(started(areDetailsExpandedByDefault), ROOT, nodes).state;
const rootRow = (state: GridState, rowId = order1Id) => select(state, topics.row(rowId));
const linesOf = (state: GridState, rowId = order1Id) => rootRow(state, rowId)!.detailPaths[0];
const levelView = (state: GridState, path = ROOT) => select(state, topics.level(path));
const openLevelCount = (state: GridState) => OpenLevels.paths(state.openLevels).length;
const setExpanded = (state: GridState, isExpanded: boolean, rowId = order1Id) =>
  send(state, { do: "setDetailsExpanded", rowId, isExpanded });

describe("loading a level", () => {
  it("fetches the root level's rows from the start, naming it by its path, and shows them when they come", () => {
    const start = createGridState(structure, false, READ_ONLY);
    expect(levelView(start)).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(kindsOf(start)).toEqual(["fetch", "outsideChanges"]);
    expect(effectsOf(start)).toContainEqual(expect.objectContaining({ kind: "fetch", path: orders }));

    const loaded = answer(start, ROOT, [order1, order2]);
    expect(loaded.notices).toEqual([]);
    expect(levelView(loaded.state)).toMatchObject({ status: "ready", rowCount: 2 });
    expect(kindsOf(loaded.state)).toEqual(["outsideChanges"]);
  });

  it("is ready with no rows when there are none", () => {
    expect(levelView(createLoadedGrid([], true))).toMatchObject({ status: "ready", rowCount: 0 });
  });

  it("shows an error and tells the host when the first fetch fails, and loads when it is fetched again", () => {
    const start = started(false);
    const ticket = ticketOf(start, ROOT)!;
    const error = new Error("503");
    const failed = fail(start, ROOT, error);
    expect(levelView(failed.state)).toMatchObject({ status: "initialError", error });
    expect(failed.notices).toEqual([{ kind: "error", error }]);
    expect(isTopicCovered(failed.invalidation, topics.level(ROOT))).toBe(true);

    for (const again of [refetchWhenShown(failed.state, ROOT), changeOutside(failed.state, orders).state]) {
      expect(levelView(again)).toMatchObject({ status: "initialLoading", error: undefined });
      expect(ticketOf(again, ROOT)).not.toBe(ticket);
      expect(levelView(answer(again, ROOT, [order1]).state)).toMatchObject({ status: "ready", rowCount: 1 });
    }
  });

  it("keeps its rows, and the levels under them, while it is fetched again and when that fails", () => {
    const start = createLoadedGrid([order1], true);
    const refreshing = refetchWhenShown(start, ROOT);
    expect(levelView(refreshing)).toMatchObject({ status: "refreshing", rowCount: 1 });

    const failed = fail(refreshing, ROOT, "timed out");
    expect(levelView(failed.state)).toMatchObject({ status: "refreshError", rowCount: 1 });
    expect(levelView(failed.state)?.error?.cause).toBe("timed out");
    expect(rootRow(failed.state)).toEqual(rootRow(start));
  });

  it("takes only the answer to its latest fetch", () => {
    const start = started(false);
    const first = ticketOf(start, ROOT)!;
    const again = refetchImmediate(start, ROOT).state;

    const late: EffectResult[] = [
      { kind: "rowsFetched", nodes: [order1] },
      { kind: "rowsFetchFailed", error: new Error("late") },
    ];
    for (const result of late) {
      const made = report(again, first, result);
      expect(made.state).toBe(again);
      expect(made.notices).toEqual([]);
    }
    expect(rootRow(answer(again, ROOT, [order2]).state, order2Id)).toBeDefined();
  });

  it("is fetched again when the data source says its rows changed, at any depth, and nothing else is", () => {
    const start = createLoadedGrid([order1, order2], true);
    const loaded = answer(start, linesOf(start), [line]).state;

    const told = changeOutside(loaded, lines);
    expect(levelView(told.state, linesOf(loaded))?.status).toBe("refreshing");
    expect(levelView(told.state)?.status).toBe("ready");

    for (const path of [
      LevelPath.child(orders, "9", "lines"),
      LevelPath.root("people"),
      LevelPath.child(lines, "a", "nowhere"),
    ]) {
      expect(changeOutside(loaded, path).state).toBe(loaded);
    }
  });

  it("fetches again what is open under the rows that have other child-level lists, at any depth, and nothing under the others", () => {
    const start = createLoadedGrid([order1, order2], true);
    const linesOf1 = linesOf(start);
    const linesOf2 = linesOf(start, order2Id);
    const withLines = answer(answer(start, linesOf1, [line]).state, linesOf2, []).state;
    const lotsOfLine = select(withLines, topics.row(lineId))!.detailPaths[0];
    const loaded = answer(withLines, lotsOfLine, []).state;

    const refetched = (path: LevelPath, changedUnderRowKeys?: SomeRows<RowKey>) => {
      const { state } = changeOutside(loaded, path, changedUnderRowKeys);
      return OpenLevels.paths(state.openLevels)
        .filter((each) => levelView(state, each)!.status === "refreshing")
        .sort();
    };
    expect(refetched(orders)).toEqual([ROOT]);
    expect(refetched(orders, ["1", "9"])).toEqual([ROOT, linesOf1, lotsOfLine].sort());
    expect(refetched(orders, ["2"])).toEqual([ROOT, linesOf2].sort());
    expect(refetched(orders, "all")).toEqual([ROOT, linesOf1, linesOf2, lotsOfLine].sort());
    expect(refetched(lines, ["a"])).toEqual([linesOf1, lotsOfLine].sort());
  });

  it("tells the host when a report names a key no row can have, and fetches again every level open under it", () => {
    const start = createLoadedGrid([order1, order2], true);
    const loaded = answer(answer(start, linesOf(start), [line]).state, linesOf(start, order2Id), []).state;
    const statuses = (state: GridState) =>
      OpenLevels.paths(state.openLevels).map((each) => levelView(state, each)!.status);
    const all = changeOutside(loaded, orders, "all");
    // "all" fetches more than a report that names no row.
    expect(statuses(all.state)).not.toEqual(statuses(changeOutside(loaded, orders).state));
    for (const changedUnderRowKeys of [["", "2"], [1 as unknown as RowKey], "some" as unknown as SomeRows<RowKey>]) {
      const made = changeOutside(loaded, orders, changedUnderRowKeys);
      expect(made.notices).toEqual([{ kind: "error", error: expect.any(Error) }]);
      expect(statuses(made.state)).toEqual(statuses(all.state));
    }
  });

  it("tells a level that loaded with no rows from one that has not loaded, while it is fetched again and when that fails", () => {
    const refreshing = refetchWhenShown(createLoadedGrid([], false), ROOT);
    expect(levelView(refreshing)).toMatchObject({ status: "refreshing", rowCount: 0 });
    expect(levelView(fail(refreshing, ROOT, new Error("503")).state)).toMatchObject({
      status: "refreshError",
      rowCount: 0,
    });
  });

  it("shows the rows of a fetch that was out when they changed or were asked for again, and then fetches them once more", () => {
    const start = started(false);
    const ticket = ticketOf(start, ROOT);
    const changed = refetchWhenShown(changeOutside(start, orders).state, ROOT);
    expect(ticketOf(changed, ROOT)).toBe(ticket);

    const first = answer(changed, ROOT, [order1]).state;
    expect(levelView(first)).toMatchObject({ status: "refreshing", rowCount: 1 });
    const second = answer(first, ROOT, [order1, order2]).state;
    expect(levelView(second)).toMatchObject({ status: "ready", rowCount: 2 });
    expect(ticketOf(second, ROOT)).toBeUndefined();
  });

  it("tells the host when that fetch fails, and still fetches once more", () => {
    const start = started(false);
    const error = new Error("503");
    const failed = fail(changeOutside(start, orders).state, ROOT, error);
    expect(failed.notices).toEqual([{ kind: "error", error }]);
    expect(levelView(failed.state)).toMatchObject({ status: "initialLoading", error: undefined });
    expect(levelView(answer(failed.state, ROOT, [order1]).state)).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("tells the host when the data source cannot be listened to, and goes on", () => {
    const start = started(false);
    const error = new Error("no socket");
    const made = report(start, "outsideChanges", { kind: "outsideChangesFailed", error });
    expect(made.notices).toEqual([{ kind: "error", error }]);
    expect(levelView(answer(made.state, ROOT, [order1]).state)?.status).toBe("ready");
  });

  it("tells the host which of the two failed when a data source throws something other than an Error", () => {
    const start = started(false);
    const [unheard] = report(start, "outsideChanges", { kind: "outsideChangesFailed", error: "offline" }).notices;
    const [unfetched] = fail(start, ROOT, "offline").notices;
    expect(unheard).toMatchObject({ kind: "error", error: { cause: "offline" } });
    expect(unfetched).toMatchObject({ kind: "error", error: { cause: "offline" } });
    expect(unheard).not.toEqual(unfetched);
  });
});

describe("the promise of refetchImmediate", () => {
  it("is named in the reply, and ends ready with the transition that takes in the rows", () => {
    const start = createLoadedGrid([order1], false);
    const asked = refetchImmediate(start, ROOT);
    expect(asked.promiseId).toEqual(expect.any(Number));
    expect(levelView(asked.state)).toMatchObject({ status: "refreshing", rowCount: 1 });

    const made = answer(asked.state, ROOT, [order1, order2]);
    expect(made.notices).toEqual([{ kind: "promiseEnded", promiseId: asked.promiseId, outcome: "ready" }]);
    expect(levelView(made.state)).toMatchObject({ status: "ready", rowCount: 2 });
    // The next is another promise, and refetchWhenShown makes none.
    expect(refetchImmediate(made.state, ROOT).promiseId).not.toBe(asked.promiseId);
    expect(send(made.state, { do: "refetchWhenShown", path: ROOT }).reply).toEqual({ ok: true });
  });

  it("ends as error when the fetch fails, or brings rows the grid cannot show, after the host is told why", () => {
    const { state, promiseId } = refetchImmediate(createLoadedGrid([order1], false), ROOT);
    for (const made of [fail(state, ROOT, new Error("503")), answer(state, ROOT, [order1, order1])]) {
      expect(made.notices).toEqual([
        { kind: "error", error: levelView(made.state)!.error },
        { kind: "promiseEnded", promiseId, outcome: "error" },
      ]);
    }
  });

  it("ends with the fetch that takes the place of the one that was out when it was asked for", () => {
    const first = refetchImmediate(createLoadedGrid([order1], false), ROOT);
    const second = refetchImmediate(first.state, ROOT);
    // The replaced fetch's answer does nothing.
    const late = report(second.state, ticketOf(first.state, ROOT)!, { kind: "rowsFetched", nodes: [] });
    expect(late.state).toBe(second.state);
    expect(late.notices).toEqual([]);
    expect(answer(second.state, ROOT, [order1]).notices).toEqual([
      { kind: "promiseEnded", promiseId: first.promiseId, outcome: "ready" },
      { kind: "promiseEnded", promiseId: second.promiseId, outcome: "ready" },
    ]);
  });

  it("ends with the next answer when the rows changed while its fetch was out, and one more fetch follows that no promise waits for", () => {
    const asked = refetchImmediate(createLoadedGrid([order1], false), ROOT);
    const changed = changeOutside(asked.state, orders).state;
    const { promiseId } = asked;
    const error = new Error("503");
    const failed = fail(changed, ROOT, error);
    expect(failed.notices).toEqual([
      { kind: "error", error },
      { kind: "promiseEnded", promiseId, outcome: "error" },
    ]);
    const answered = answer(changed, ROOT, [order1, order2]);
    expect(answered.notices).toEqual([{ kind: "promiseEnded", promiseId, outcome: "ready" }]);
    expect(levelView(answered.state)).toMatchObject({ status: "refreshing", rowCount: 2 });
    for (const { state } of [failed, answered]) {
      const last = answer(state, ROOT, [order1]);
      expect(last.notices).toEqual([]);
      expect(ticketOf(last.state, ROOT)).toBeUndefined();
    }
  });

  it("ends as disposed when the level closes, shown or hidden, and when the grid is disposed", () => {
    const loaded = answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state;
    for (const state of [loaded, setExpanded(loaded, false).state]) {
      const asked = refetchImmediate(state, lines);
      const ended = [{ kind: "promiseEnded", promiseId: asked.promiseId, outcome: "disposed" }];
      // The level closes when its row leaves the data.
      expect(answer(refetchWhenShown(asked.state, ROOT), ROOT, []).notices).toEqual(ended);
      expect(send(asked.state, { do: "dispose" }).notices).toEqual(ended);
    }
  });

  it("is made for a level that was never opened, whose row stays collapsed and has its rows once it is expanded", () => {
    const asked = refetchImmediate(createLoadedGrid([order1, order2], false), lines);
    expect(effectsOf(asked.state)).toContainEqual(expect.objectContaining({ kind: "fetch", path: lines }));
    expect(rootRow(asked.state)).toMatchObject({ isDetailsExpanded: false, detailPaths: [] });
    expect(send(asked.state, { do: "moveCursor", to: { rowId: lineId } }).reply).toEqual({
      ok: false,
      refusal: { why: "noSuchRow" },
    });

    const answered = answer(asked.state, lines, [line]);
    expect(answered.notices).toEqual([{ kind: "promiseEnded", promiseId: asked.promiseId, outcome: "ready" }]);
    expect(rootRow(answered.state)).toMatchObject({ isDetailsExpanded: false, detailPaths: [] });
    expect(send(answered.state, { do: "moveCursor", to: { rowId: lineId } }).reply).toEqual({
      ok: false,
      refusal: { why: "levelHidden" },
    });

    const expanded = setExpanded(answered.state, true).state;
    expect(linesOf(expanded)).toBe(lines);
    expect(levelView(expanded, lines)).toMatchObject({ status: "ready", rowCount: 1 });
    expect(kindsOf(expanded)).toEqual(["outsideChanges"]);
  });

  it("waits on the same fetch when the row is expanded before it is answered", () => {
    const asked = refetchImmediate(createLoadedGrid([order1], false), lines);
    const expanded = setExpanded(asked.state, true).state;
    expect(ticketOf(expanded, lines)).toBe(ticketOf(asked.state, lines));
    expect(answer(expanded, lines, [line]).notices).toEqual([
      { kind: "promiseEnded", promiseId: asked.promiseId, outcome: "ready" },
    ]);
  });

  it("opens the row's other levels too, which are fetched once the row is expanded", () => {
    const withNotes: GridStructure = {
      rootLevelName: "orders",
      levels: {
        ...structure.levels,
        orders: { columns: [{ id: "customer" }], childLevels: ["lines", "notes"] },
        notes: { columns: [{ id: "text" }], childLevels: [] },
      },
    };
    const notes = LevelPath.child(orders, "1", "notes");
    const start = answer(createGridState(withNotes, false, READ_ONLY), ROOT, [order1]).state;
    const asked = refetchImmediate(start, notes);
    expect([lines, notes].map((path) => ticketOf(asked.state, path) !== undefined)).toEqual([false, true]);
    // The lines have no rows yet and nothing has failed, though nothing is out for them.
    expect(levelView(asked.state, lines)).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(brokenRules(asked.state)).toEqual([]);

    const expanded = setExpanded(answer(asked.state, notes, []).state, true).state;
    expect(rootRow(expanded)!.detailPaths).toEqual([lines, notes]);
    expect([lines, notes].map((path) => levelView(expanded, path)?.status)).toEqual(["initialLoading", "ready"]);
  });

  it("ends as disposed when the row leaves before the first fetch of its never expanded level is answered", () => {
    const asked = refetchImmediate(createLoadedGrid([order1, order2], false), lines);
    const left = answer(refetchWhenShown(asked.state, ROOT), ROOT, [order2]);
    expect(left.notices).toEqual([{ kind: "promiseEnded", promiseId: asked.promiseId, outcome: "disposed" }]);
    expect(kindsOf(left.state)).toEqual(["outsideChanges"]);
    expect(openLevelCount(left.state)).toBe(1);
  });

  it("is refused, and fetches nothing, for a level the grid cannot know is there", () => {
    const state = createLoadedGrid([order1, total], false);
    const refusals = [
      { path: LevelPath.child(orders, "99", "lines"), why: "noSuchRow" },
      // No level is under a total: the path names a record with its key.
      { path: LevelPath.child(orders, "total", "lines"), why: "noSuchRow" },
      { path: LevelPath.child(orders, "1", "lots"), why: "noSuchLevel" },
      { path: LevelPath.root("lines"), why: "noSuchLevel" },
      // Order 1's lines were never opened, so nothing says that line a is there.
      { path: LevelPath.child(lines, "a", "lots"), why: "noSuchLevel" },
    ];
    for (const { path, why } of refusals) {
      const refused = send(state, { do: "refetchImmediate", path });
      expect(refused.reply).toEqual({ ok: false, refusal: { why } });
      expect(refused.state).toBe(state);
    }
    // There are no rows of order 1's lines to be out of date.
    expect(send(state, { do: "refetchWhenShown", path: lines }).reply).toEqual({
      ok: false,
      refusal: { why: "noSuchLevel" },
    });
  });
});

describe("expanding rows", () => {
  it("starts with every row or no row expanded", () => {
    const expanded = (areDetailsExpandedByDefault: boolean) => {
      const state = createLoadedGrid([order1, order2], areDetailsExpandedByDefault);
      return [order1Id, order2Id].map((rowId) => rootRow(state, rowId)?.isDetailsExpanded);
    };
    expect(expanded(true)).toEqual([true, true]);
    expect(expanded(false)).toEqual([false, false]);
  });

  it("starts the rows of a level as the level's own options say, until every row of the grid is set", () => {
    // The lots of a line are shown only when asked for, in a grid that shows every other detail level.
    const { orders: ofOrders, lines: ofLines, lots } = structure.levels;
    const ownStart = { ...ofLines, options: { areDetailsExpandedByDefault: false } };
    const grid = createGridState(
      { ...structure, levels: { orders: ofOrders, lines: ownStart, lots } },
      true,
      READ_ONLY,
    );
    const isLineExpanded = (state: GridState, path = lines) =>
      select(state, topics.row(RowId.createForEntity(path, "a")))?.isDetailsExpanded;

    const loaded = answer(answer(grid, ROOT, [order1, order2]).state, lines, [line]).state;
    expect(rootRow(loaded)?.isDetailsExpanded).toBe(true);
    expect(isLineExpanded(loaded)).toBe(false);

    // Setting the lines of one order says nothing of those of another, and setting every row speaks for the lines still to come.
    const lines2 = LevelPath.child(orders, "2", "lines");
    const ofOneOrder = send(loaded, { do: "setAllDetailsExpanded", path: lines, areExpanded: true }).state;
    expect([isLineExpanded(ofOneOrder), isLineExpanded(answer(ofOneOrder, lines2, [line]).state, lines2)]).toEqual([
      true,
      false,
    ]);
    const ofEveryRow = send(loaded, { do: "setAllDetailsExpanded", path: null, areExpanded: true }).state;
    expect(isLineExpanded(answer(ofEveryRow, lines2, [line]).state, lines2)).toBe(true);
  });

  it("opens a row's child level and asks for its rows, and reports no other row", () => {
    const start = createLoadedGrid([order1, order2], false);
    const opened = setExpanded(start, true);
    expect(opened.reply).toEqual({ ok: true });
    const path = linesOf(opened.state);
    // The row, the open levels, and every topic of the level that opened, and nothing else.
    expect(opened.invalidation).toEqual(
      Invalidation.create([topics.row(order1Id), topicSets.allOfLevel(path), topics.openLevels()]),
    );

    expect(levelView(opened.state, path)?.status).toBe("initialLoading");
    expect(effectsOf(opened.state)).toContainEqual(expect.objectContaining({ kind: "fetch", path: lines }));

    const { state } = answer(opened.state, path, [line]);
    expect(
      ListedRows.referencesBetween(select(state, topics.rowSequence(path))!, 0, Infinity).map((row) => row!.id),
    ).toEqual([lineId]);
  });

  it("keeps every level under a row that collapses, hidden, and the fetches out for them, whose rows are kept", () => {
    const start = createLoadedGrid([order1], true);
    const path = linesOf(start);
    const loaded = answer(start, path, [line]).state;
    expect(openLevelCount(loaded)).toBe(3); // The root, the lines, and the lots, whose rows are still on their way.
    const lots = select(loaded, topics.row(lineId))!.detailPaths[0];
    const lotsFetch = ticketOf(loaded, lots)!;

    const hidden = setExpanded(loaded, false);
    expect(rootRow(hidden.state)).toMatchObject({ isDetailsExpanded: false, detailPaths: [] });
    expect(openLevelCount(hidden.state)).toBe(3);
    expect(levelView(hidden.state, lines)).toMatchObject({ status: "ready", rowCount: 1 });
    expect(ticketOf(hidden.state, lots)).toBe(lotsFetch);

    const answered = answer(hidden.state, lots, [{ rowKey: "x", levelName: "lots", values: { lot: "L1" } }]).state;
    expect(levelView(answered, lots)).toMatchObject({ status: "ready", rowCount: 1 });
    const shown = setExpanded(answered, true).state;
    expect(levelView(shown, lots)).toMatchObject({ status: "ready", rowCount: 1 });
    expect(kindsOf(shown)).toEqual(["outsideChanges"]);
  });

  it("shows a row's levels again as they were when it is expanded again, with the fetch that was out for one still out", () => {
    const start = createLoadedGrid([order1], true);
    const loaded = answer(start, linesOf(start), [line]).state;
    const lots = select(loaded, topics.row(lineId))!.detailPaths[0];
    const lotsFetch = ticketOf(loaded, lots)!;
    const opened = setExpanded(setExpanded(loaded, false).state, true).state;
    // The same level, with the same rows, and no fetch of its own.
    expect(linesOf(opened)).toBe(lines);
    expect(levelView(opened, lines)).toMatchObject({ status: "ready", rowCount: 1 });
    expect(ticketOf(opened, lines)).toBeUndefined();
    expect(select(opened, topics.rowSequence(lines))).toBe(select(loaded, topics.rowSequence(lines)));
    expect(select(opened, topics.row(lineId))?.isDetailsExpanded).toBe(true);
    expect(levelView(opened, lots)?.status).toBe("initialLoading");
    expect(ticketOf(opened, lots)).toBe(lotsFetch);
  });

  it("fetches a level once, however often its row is collapsed and expanded after its rows came", () => {
    const opened = setExpanded(createLoadedGrid([order1], false), true).state;
    const fetched = answer(opened, lines, [line]).state;
    const tickets = new Set<Ticket>([ticketOf(opened, lines)!]);
    let state = fetched;
    for (const isExpanded of [false, true, false, true]) {
      state = setExpanded(state, isExpanded).state;
      const ticket = ticketOf(state, lines);
      if (ticket) tickets.add(ticket);
    }
    expect(tickets.size).toBe(1);
    expect(select(state, topics.listedRows(lines))).toBe(select(fetched, topics.listedRows(lines)));
    expect(select(state, topics.row(lineId))?.source).toBe(select(fetched, topics.row(lineId))?.source);
  });

  it("does not try again when a level whose fetch failed while it was hidden is shown", () => {
    const hidden = setExpanded(setExpanded(createLoadedGrid([order1], false), true).state, false).state;
    const error = new Error("503");
    const failed = fail(hidden, lines, error);
    expect(failed.notices).toEqual([{ kind: "error", error }]);
    const shown = setExpanded(failed.state, true).state;
    expect(levelView(shown, lines)).toMatchObject({ status: "initialError", error });
    expect(ticketOf(shown, lines)).toBeUndefined();
  });

  it("gives a row expanded in a hidden level its levels once that level is shown", () => {
    const loaded = answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state;
    const hidden = setExpanded(loaded, false).state;
    const expandedWhileHidden = setExpanded(hidden, true, lineId);
    expect(expandedWhileHidden.reply).toEqual({ ok: true });
    expect(select(expandedWhileHidden.state, topics.row(lineId))).toMatchObject({
      isDetailsExpanded: true,
      detailPaths: [],
    });
    expect(openLevelCount(expandedWhileHidden.state)).toBe(2);

    const shownBy = setExpanded(expandedWhileHidden.state, true);
    expect(shownBy.invalidation.scopes).toContainEqual(topics.row(lineId));
    const shown = shownBy.state;
    const lots = select(shown, topics.row(lineId))!.detailPaths[0];
    expect(lots).toBe(LevelPath.child(lines, "a", "lots"));
    expect(levelView(shown, lots)?.status).toBe("initialLoading");
  });

  it("fetches a hidden level that is asked to, or whose rows change, only once it is shown", () => {
    const loaded = answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state;
    const hidden = setExpanded(loaded, false).state;
    for (const asked of [refetchWhenShown(hidden, lines), changeOutside(hidden, ROOT, ["1"]).state]) {
      expect(levelView(asked, lines)).toMatchObject({ status: "ready", rowCount: 1 });
      expect(ticketOf(asked, lines)).toBeUndefined();
      expect(levelView(setExpanded(asked, true).state, lines)?.status).toBe("refreshing");
    }
  });

  it("fetches a hidden level at once with refetchImmediate, and takes its rows while it is hidden", () => {
    const loaded = answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state;
    const hidden = setExpanded(loaded, false).state;
    const asked = refetchImmediate(hidden, lines);
    expect(ticketOf(asked.state, lines)).toBeDefined();

    const made = answer(asked.state, lines, []);
    expect(made.notices).toEqual([{ kind: "promiseEnded", promiseId: asked.promiseId, outcome: "ready" }]);
    expect(levelView(made.state, lines)).toMatchObject({ status: "ready", rowCount: 0 });
    const shown = setExpanded(made.state, true).state;
    expect(ticketOf(shown, lines)).toBeUndefined();
  });

  it("ends the promise of a hidden level's fetch when it is answered, and fetches again once shown if the rows changed meanwhile", () => {
    const hidden = setExpanded(
      answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state,
      false,
    ).state;
    const asked = refetchImmediate(hidden, lines);
    for (const changed of [refetchWhenShown(asked.state, lines), changeOutside(asked.state, ROOT, ["1"]).state]) {
      expect(ticketOf(changed, lines)).toBe(ticketOf(asked.state, lines));
      const answered = answer(changed, lines, [line]);
      expect(answered.notices).toEqual([{ kind: "promiseEnded", promiseId: asked.promiseId, outcome: "ready" }]);
      expect(ticketOf(answered.state, lines)).toBeUndefined();
      expect(levelView(answered.state, lines)).toMatchObject({ status: "ready", rowCount: 1 });
      expect(levelView(setExpanded(answered.state, true).state, lines)?.status).toBe("refreshing");
    }
  });

  it("refuses a command for a level while it is closed, and takes it once the level is open again", () => {
    const loaded = answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state;
    const commands: GridCommand[] = [
      { do: "refetchWhenShown", path: lines },
      { do: "setDetailsExpanded", rowId: lineId, isExpanded: true },
    ];
    // The level closes when its row leaves the data.
    const closed = answer(refetchWhenShown(loaded, ROOT), ROOT, []).state;
    expect(OpenLevels.isOpen(closed.openLevels, lines)).toBe(false);
    for (const command of commands)
      expect(send(closed, command).reply).toEqual({ ok: false, refusal: { why: "noSuchLevel" } });

    const reopened = answer(answer(refetchWhenShown(closed, ROOT), ROOT, [order1]).state, lines, [line]).state;
    for (const command of commands) expect(send(reopened, command).reply).toEqual({ ok: true });
  });

  it("opens, fetches and expands nothing under a row that the data source says cannot be expanded", () => {
    const state = createLoadedGrid([{ ...order1, canExpandDetails: false }, order2], true);

    expect(rootRow(state)).toMatchObject({ canExpandDetails: false, isDetailsExpanded: false });
    expect(ticketOf(state, lines)).toBeUndefined();
    expect(send(state, { do: "setDetailsExpanded", rowId: order1Id, isExpanded: true }).reply).toEqual({
      ok: false,
      refusal: { why: "notExpandable" },
    });
    expect(rootRow(state, order2Id)).toMatchObject({ canExpandDetails: true, isDetailsExpanded: true });
  });

  it("changes nothing when the row is already as asked", () => {
    const state = createLoadedGrid([order1], true);
    const made = setExpanded(state, true);
    expect(made.reply).toEqual({ ok: true });
    expect(made.state).toBe(state);
    expect(made.invalidation).toBe(Invalidation.NONE);
  });

  it("refuses a level or a row that is gone or that never expands, and leaves the state alone", () => {
    const state = createLoadedGrid([order1, total], true);
    const refusals: [GridCommand, string][] = [
      [{ do: "setDetailsExpanded", rowId: order2Id, isExpanded: true }, "noSuchRow"],
      [
        { do: "setDetailsExpanded", rowId: RowId.create(orders, "summary", "total"), isExpanded: true },
        "notExpandable",
      ],
      [
        {
          do: "setDetailsExpanded",
          rowId: RowId.createForEntity(LevelPath.child(orders, "9", "lines"), "a"),
          isExpanded: true,
        },
        "noSuchLevel",
      ],
      [{ do: "refetchWhenShown", path: LevelPath.child(orders, "9", "lines") }, "noSuchLevel"],
    ];
    for (const [command, why] of refusals) {
      const made = send(state, command);
      expect(made).toEqual({
        state,
        invalidation: Invalidation.NONE,
        notices: [],
        reply: { ok: false, refusal: { why } },
      });
      expect(made.state).toBe(state);
    }
  });
});

describe("expanding or collapsing every row", () => {
  const all = (state: GridState, path: LevelPath | null, areExpanded: boolean) =>
    send(state, { do: "setAllDetailsExpanded", path, areExpanded });
  const lines2 = LevelPath.child(orders, "2", "lines");

  it("expands every row of one level, but not the rows of the levels under them", () => {
    const expanded = all(createLoadedGrid([order1, order2], false), ROOT, true);
    expect(expanded.reply).toEqual({ ok: true });
    expect([order1Id, order2Id].map((rowId) => rootRow(expanded.state, rowId)?.isDetailsExpanded)).toEqual([
      true,
      true,
    ]);
    expect(expanded.invalidation.scopes).toContainEqual(topicSets.allOfLevel(ROOT));

    const loaded = answer(expanded.state, lines, [line]).state;
    expect(select(loaded, topics.row(lineId))).toMatchObject({ isDetailsExpanded: false, detailPaths: [] });
  });

  it("opens the levels of a very long list at once, and closes them when its rows are gone", () => {
    // Enough rows to overflow the stack, were each change passed as an argument.
    const manyOrders = Array.from({ length: 150_000 }, (_, index) => ({ ...order1, rowKey: String(index) }));
    const expanded = all(createLoadedGrid(manyOrders, false), ROOT, true).state;
    expect(openLevelCount(expanded)).toBe(manyOrders.length + 1);

    const emptied = answer(refetchWhenShown(expanded, ROOT), ROOT, []).state;
    expect(openLevelCount(emptied)).toBe(1);
  }, 30_000);

  it("fetches nothing for kept levels that are not stale when every row is collapsed and expanded again", () => {
    const start = createLoadedGrid([order1, order2], true);
    const loaded = answer(answer(start, lines, [line]).state, lines2, []).state;
    const collapsed = all(loaded, null, false);
    expect(collapsed.invalidation.scopes).toContainEqual(topicSets.allLevels());
    expect(rootRow(collapsed.state)).toMatchObject({ isDetailsExpanded: false, detailPaths: [] });
    expect(openLevelCount(collapsed.state)).toBe(openLevelCount(loaded));

    const expanded = all(collapsed.state, null, true).state;
    for (const path of [lines, lines2]) {
      expect(ticketOf(expanded, path)).toBeUndefined();
      expect(levelView(expanded, path)?.status).toBe("ready");
    }
    expect(select(expanded, topics.listedRows(lines))).toBe(select(loaded, topics.listedRows(lines)));
  });

  it("opens and fetches what Expand All shows, and leaves those fetches out through Collapse All and Expand All", () => {
    // Order 1's lines have loaded and are shown, with their one line collapsed; order 2 was never expanded.
    const loaded = answer(setExpanded(createLoadedGrid([order1, order2], false), true).state, lines, [line]).state;
    const lots = LevelPath.child(lines, "a", "lots");

    const expanded = all(loaded, null, true).state;
    expect(brokenRules(expanded)).toEqual([]);
    expect(levelView(expanded, lines)?.status).toBe("ready");
    for (const path of [lines2, lots]) expect(levelView(expanded, path)?.status).toBe("initialLoading");

    const collapsed = all(expanded, null, false).state;
    expect(brokenRules(collapsed)).toEqual([]);
    expect(openLevelCount(collapsed)).toBe(openLevelCount(expanded));

    const again = all(collapsed, null, true).state;
    expect(brokenRules(again)).toEqual([]);
    for (const path of [lines, lines2, lots]) expect(ticketOf(again, path)).toBe(ticketOf(expanded, path));
  });

  it("keeps a row collapsed by hand after every row was expanded, through a refetch", () => {
    const expanded = all(createLoadedGrid([order1, order2], false), ROOT, true).state;
    const collapsed = setExpanded(expanded, false).state;
    const { state } = answer(refetchWhenShown(collapsed, ROOT), ROOT, [order1, order2]);
    expect([order1Id, order2Id].map((rowId) => rootRow(state, rowId)?.isDetailsExpanded)).toEqual([false, true]);
  });

  it("changes nothing and redraws nothing when every row already is as asked", () => {
    const expanded = all(createLoadedGrid([order1, order2], false), null, true).state;
    for (const path of [null, ROOT]) {
      const again = all(expanded, path, true);
      expect(again.state).toBe(expanded);
      expect(again.invalidation).toBe(Invalidation.NONE);
    }
    const collapsed = all(expanded, ROOT, false).state;
    expect(all(collapsed, ROOT, false).state).toBe(collapsed);
  });

  it("gives a kept level shown again by expanding every row the levels of its rows that were expanded while it was hidden", () => {
    const loaded = answer(setExpanded(createLoadedGrid([order1, order2], false), true).state, lines, [line]).state;
    // Order 1's lines are hidden; a line expanded now opens nothing until they are shown.
    const lineExpanded = setExpanded(setExpanded(loaded, false).state, true, lineId).state;
    expect(select(lineExpanded, topics.row(lineId))).toMatchObject({ isDetailsExpanded: true, detailPaths: [] });
    const { state } = all(lineExpanded, ROOT, true);
    expect(select(state, topics.row(lineId))!.detailPaths).toHaveLength(1);
    expect(openLevelCount(state)).toBe(openLevelCount(lineExpanded) + 2);
  });

  it("refuses a level that is not open, and leaves the state alone", () => {
    const state = createLoadedGrid([order1], false);
    const made = all(state, LevelPath.child(orders, "9", "lines"), true);
    expect(made.reply).toEqual({ ok: false, refusal: { why: "noSuchLevel" } });
    expect(made.state).toBe(state);
  });
});

describe("rows that are fetched again", () => {
  const again = (state: GridState, nodes: unknown) => answer(refetchWhenShown(state, ROOT), ROOT, nodes);

  it("stay as the user left them, and new rows get the default", () => {
    const start = setExpanded(createLoadedGrid([order1], true), false).state;
    const { state } = again(start, [order2, { ...order1, values: { customer: "Renamed" } }]);

    expect(
      ListedRows.referencesBetween(select(state, topics.rowSequence(ROOT))!, 0, Infinity).map((row) => row!.id),
    ).toEqual([order2Id, order1Id]);
    expect(rootRow(state)).toMatchObject({ isDetailsExpanded: false, source: { values: { customer: "Renamed" } } });
    expect(rootRow(state, order2Id)?.isDetailsExpanded).toBe(true);
  });

  it("keep their levels, and the rows in them, whether or not their values changed", () => {
    const start = createLoadedGrid([order1, order2], true);
    const path = linesOf(start);
    const loaded = answer(start, path, [line]).state;
    const renamed = { ...order1, values: { customer: "Renamed" } };
    const { state } = again(loaded, [renamed, order2]);

    expect(rootRow(state)!.detailPaths).toBe(rootRow(loaded)!.detailPaths);
    expect(select(state, topics.listedRows(path))).toBe(select(loaded, topics.listedRows(path)));
    expect(rootRow(state)!.source.values.customer).toBe("Renamed");
    expect(rootRow(state, order2Id)).toEqual(rootRow(loaded, order2Id));
    expect(rootRow(state, order2Id)!.source).toBe(rootRow(loaded, order2Id)!.source);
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
    const start = setExpanded(createLoadedGrid([order1], false), true).state;
    const path = linesOf(start);
    const without = again(start, [order2]);
    expect(levelView(without.state, path)).toBeUndefined();
    expect(openLevelCount(without.state)).toBe(1);
    expect(isTopicCovered(without.invalidation, topics.openLevels())).toBe(true);
    expect(select(without.state, topics.openLevels())).not.toEqual(select(start, topics.openLevels()));

    expect(rootRow(again(without.state, [order1]).state)).toMatchObject({ isDetailsExpanded: true });
  });

  it("end the levels under a row that became a kind that never expands", () => {
    const start = createLoadedGrid([order1], true);
    const { state } = again(start, [{ ...order1, kind: "summary" }]);
    expect(openLevelCount(state)).toBe(1);
  });

  it("end the levels under a row that the data source now says cannot be expanded, and put the cursor on it", () => {
    let state = answer(createLoadedGrid([order1, order2], true), lines, [line]).state;
    state = send(state, { do: "moveCursor", to: { rowId: lineId, colId: "sku" } }).state;

    const { state: after } = again(state, [{ ...order1, canExpandDetails: false }, order2]);

    expect(OpenLevels.isOpen(after.openLevels, lines)).toBe(false);
    expect(select(after, topics.cursor())).toMatchObject({ at: "cell", rowId: order1Id });
    expect(brokenRules(after)).toEqual([]);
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
    [
      "a key only the grid makes",
      [good, { ...good, rowKey: createDraftKey(1) }],
      /^orders\[1\] \(rowKey "nuagrid2:draft:1"\): the grid keeps keys of this form/,
    ],
    ["a kind only the grid makes", [{ ...good, kind: "draft" }], /^orders\[0\] \(rowKey "1"\): unknown kind "draft"/],
    [
      "a canExpandDetails that is not a boolean",
      [{ ...good, canExpandDetails: 0 }],
      /^orders\[0\] \(rowKey "1"\): canExpandDetails .* got 0/,
    ],
    [
      "an isListedOnlyForSearchResultDescendant that is not a boolean",
      [{ ...good, isListedOnlyForSearchResultDescendant: "yes" }],
      /^orders\[0\] \(rowKey "1"\): isListedOnlyForSearchResultDescendant .* got "yes"/,
    ],
    ["no values", [{ rowKey: "1" }], /^orders\[0\] \(rowKey "1"\): values/],
    [
      "a list as childLevels",
      [{ ...good, childLevels: [line] }],
      /^orders\[0\] \(rowKey "1"\): childLevels .* got a list/,
    ],
    ["the same rowKey twice", [good, order2, { ...good }], /^orders\[2\] \(rowKey "1"\): orders\[0\] already/],
    [
      "a summary row with the rowKey of a record after it",
      [{ ...good, kind: "summary" }, good],
      /^orders\[1\] \(rowKey "1"\): orders\[0\] already/,
    ],
  ])("fail the load for %s, say where it is, and leave the rows that were there", (_what, nodes, message) => {
    const start = createLoadedGrid([order1, order2], true);
    const made = answer(refetchWhenShown(start, ROOT), ROOT, nodes);
    expect(select(made.state, topics.listedRows(ROOT))).toBe(select(start, topics.listedRows(ROOT)));
    expect(openLevelCount(made.state)).toBe(openLevelCount(start));
    expect(levelView(made.state)?.status).toBe("refreshError");
    expect(made.notices).toEqual([{ kind: "error", error: levelView(made.state)!.error }]);
    expect(levelView(made.state)!.error!.message).toMatch(message);
  });

  it("fail only their own level, and the message says which row it is under", () => {
    const start = createLoadedGrid([order1], true);
    const { state } = answer(start, linesOf(start), [line, line]);
    expect(levelView(state)?.status).toBe("ready");
    expect(levelView(state, linesOf(start))?.error?.message).toMatch(
      /^orders \(rowKey "1"\) > lines\[1\] \(rowKey "a"\): .*already/,
    );
  });
});

describe("the cursor", () => {
  const press = (state: GridState, rowId: RowId, colId: string) =>
    send(state, { do: "press", rowId, colId, isDouble: false });
  const cursorOf = (state: GridState) => select(state, topics.cursor());

  it("goes where a press lands, and wakes only the host's reads of it and of the range, and the cell it left and the one it came to", () => {
    const loaded = createLoadedGrid([order1, order2], false);
    const first = press(loaded, order1Id, "customer");
    expect(first.reply).toEqual({ ok: true });
    expect(cursorOf(first.state)).toEqual({ at: "cell", rowId: order1Id, colId: "customer" });
    expect(select(first.state, topics.cell(order1Id, "customer"))?.isCursor).toBe(true);
    expect(first.invalidation).toEqual(
      Invalidation.create([topics.cursor(), topics.cellRange(), topics.cell(order1Id, "customer")]),
    );
    const focusCursor = { kind: "dom", path: orders, request: { kind: "focusCursor" } };
    expect(first.notices).toEqual([focusCursor, { kind: "cursorChanged", location: cursorOf(first.state) }]);
    // A press where the cursor is takes focus again, and is no change to tell the host of.
    expect(press(first.state, order1Id, "customer").notices).toEqual([focusCursor]);
    expect(effectsOf(first.state)).toEqual(effectsOf(loaded));

    const second = press(first.state, order2Id, "customer");
    expect(cursorOf(second.state)).toEqual({ at: "cell", rowId: order2Id, colId: "customer" });
    expect(select(second.state, topics.cell(order1Id, "customer"))?.isCursor).toBe(false);
    expect(second.invalidation).toEqual(
      Invalidation.create([
        topics.cursor(),
        topics.cellRange(),
        topics.cell(order1Id, "customer"),
        topics.cell(order2Id, "customer"),
      ]),
    );
  });

  it("is put on a cell, on a whole row, or nowhere by a host command, and a cursor on a row wakes the row", () => {
    const loaded = createLoadedGrid([order1, order2], false);
    const toCell = send(loaded, { do: "moveCursor", to: { rowId: order2Id, colId: "customer" } });
    expect(toCell.invalidation).toEqual(
      Invalidation.create([topics.cursor(), topics.cellRange(), topics.cell(order2Id, "customer")]),
    );
    expect(toCell.notices).toEqual([
      { kind: "dom", path: orders, request: { kind: "focusCursor" } },
      { kind: "dom", path: orders, request: { kind: "reveal", rowId: order2Id, colId: "customer" } },
      { kind: "cursorChanged", location: { at: "cell", rowId: order2Id, colId: "customer" } },
    ]);
    const onCell = send(toCell.state, {
      do: "moveCursor",
      to: { rowId: order1Id, colId: "customer" },
      focus: "keep",
      scroll: "keep",
    });
    expect(onCell.notices).toEqual([
      { kind: "cursorChanged", location: { at: "cell", rowId: order1Id, colId: "customer" } },
    ]);
    const onRow = send(onCell.state, { do: "moveCursor", to: { rowId: order2Id } });
    expect(cursorOf(onRow.state)).toEqual({ at: "row", rowId: order2Id });
    expect(rootRow(onRow.state, order2Id)?.isCursor).toBe(true);
    expect(onRow.invalidation).toEqual(
      Invalidation.create([
        topics.cursor(),
        topics.cellRange(),
        topics.cell(order1Id, "customer"),
        topics.row(order2Id),
      ]),
    );
    const nowhere = send(onRow.state, { do: "moveCursor", to: null });
    expect(cursorOf(nowhere.state)).toEqual({ at: "none" });
    expect(nowhere.invalidation).toEqual(
      Invalidation.create([topics.cursor(), topics.cellRange(), topics.row(order2Id)]),
    );
    expect(nowhere.notices).toEqual([
      { kind: "dom", path: orders, request: { kind: "returnFocusToGrid" } },
      { kind: "cursorChanged", location: { at: "none" } },
    ]);
    expect(send(nowhere.state, { do: "moveCursor", to: null }).notices).toEqual([]);
  });

  it("goes on a row of a level under a row, once that level is shown", () => {
    const shown = answer(setExpanded(createLoadedGrid([order1], false), true).state, lines, [line]).state;
    expect(cursorOf(press(shown, lineId, "sku").state)).toEqual({ at: "cell", rowId: lineId, colId: "sku" });
  });

  it("refuses a row it cannot be put on, and leaves the state alone", () => {
    const shown = answer(setExpanded(createLoadedGrid([order1, total], false), true).state, lines, [line]).state;
    const hidden = setExpanded(shown, false).state;
    const totalId = RowId.create(orders, "summary", "total");
    const cases: [GridState, GridCommand, string][] = [
      [
        shown,
        { do: "moveCursor", to: { rowId: RowId.createForEntity(LevelPath.child(orders, "2", "lines"), "a") } },
        "noSuchLevel",
      ],
      [shown, { do: "moveCursor", to: { rowId: order2Id, colId: "customer" } }, "noSuchRow"],
      [hidden, { do: "moveCursor", to: { rowId: lineId, colId: "sku" } }, "levelHidden"],
      [hidden, { do: "press", rowId: lineId, colId: "sku", isDouble: false }, "levelHidden"],
      [shown, { do: "moveCursor", to: { rowId: totalId } }, "cannotHoldCursor"],
      [shown, { do: "moveCursor", to: { rowId: order1Id, colId: "sku" } }, "noSuchColumn"],
      [shown, { do: "press", rowId: lineId, colId: "lot", isDouble: false }, "noSuchColumn"],
    ];
    for (const [state, command, why] of cases) {
      expect(send(state, command)).toEqual({
        state,
        invalidation: Invalidation.NONE,
        notices: [],
        reply: { ok: false, refusal: { why } },
      });
    }
    // A summary row takes the cursor on a cell, and a row of a hidden level can still be expanded.
    expect(cursorOf(press(shown, totalId, "customer").state)).toEqual({
      at: "cell",
      rowId: totalId,
      colId: "customer",
    });
    expect(setExpanded(hidden, true, lineId).reply).toEqual({ ok: true });
  });

  it("is let go of with the grid, which tells the host of no change of it", () => {
    const placed = press(createLoadedGrid([order1], false), order1Id, "customer").state;
    const ended = send(placed, { do: "dispose" });
    expect(cursorOf(ended.state)).toEqual({ at: "none" });
    expect(ended.notices).toEqual([]);
  });
});

describe("the cursor, when its row or a row above it is removed or hidden", () => {
  const customersStructure: GridStructure = {
    rootLevelName: "customers",
    levels: {
      customers: { columns: [{ id: "name" }, { id: "city" }], childLevels: ["orders"] },
      orders: { columns: [{ id: "total" }, { id: "status" }], childLevels: ["lines"] },
      lines: { columns: [{ id: "sku" }], childLevels: [] },
    },
  };
  const customers = LevelPath.root("customers");
  const customer = (rowKey: string): RowNode => ({
    rowKey,
    levelName: "customers",
    values: { name: rowKey, city: "Kochi" },
  });
  const order = (rowKey: string, kind?: "summary"): RowNode => ({
    rowKey,
    levelName: "orders",
    values: { total: 10, status: "Open" },
    ...(kind && { kind }),
  });
  const acme = RowId.createForEntity(customers, "acme");
  const beta = RowId.createForEntity(customers, "beta");
  const ordersOfAcme = LevelPath.child(customers, "acme", "orders");
  const orderOfAcme = (key: string) => RowId.createForEntity(ordersOfAcme, key);
  const linesOf7 = LevelPath.child(ordersOfAcme, "7", "lines");
  const cursorOf = (state: GridState) => select(state, topics.cursor());
  const press = (state: GridState, rowId: RowId, colId: string) =>
    send(state, { do: "press", rowId, colId, isDouble: false }).state;

  /** Customers acme, beta and gamma; acme expanded, with orders 6, 7 and 8; order 7 expanded, with line a. */
  const loaded = (() => {
    let state = createGridState(customersStructure, false, READ_ONLY);
    state = answer(state, customers, [customer("acme"), customer("beta"), customer("gamma")]).state;
    state = send(state, { do: "setDetailsExpanded", rowId: acme, isExpanded: true }).state;
    state = answer(state, ordersOfAcme, [order("6"), order("7"), order("8")]).state;
    state = send(state, { do: "setDetailsExpanded", rowId: orderOfAcme("7"), isExpanded: true }).state;
    return answer(state, linesOf7, [{ rowKey: "a", levelName: "lines", values: { sku: "BEAN" } }]).state;
  })();
  /** The user stood on Acme's City, then pressed order 7's Total. */
  const onOrder7 = press(press(loaded, acme, "city"), orderOfAcme("7"), "total");

  it("goes to the collapsed row, in the column last used in its level, in the same transition, taking no focus", () => {
    const collapsed = send(onOrder7, { do: "setDetailsExpanded", rowId: acme, isExpanded: false });
    expect(cursorOf(collapsed.state)).toEqual({ at: "cell", rowId: acme, colId: "city" });
    expect(isTopicCovered(collapsed.invalidation, topics.cell(acme, "city"))).toBe(true);
    expect(collapsed.notices).toEqual([
      { kind: "cursorChanged", location: { at: "cell", rowId: acme, colId: "city" } },
    ]);
  });

  it("goes to the outermost row a Collapse All hides it under, and stays where it is on Expand All", () => {
    const onLine = press(onOrder7, RowId.createForEntity(linesOf7, "a"), "sku");
    const collapsed = send(onLine, { do: "setAllDetailsExpanded", path: null, areExpanded: false }).state;
    expect(cursorOf(collapsed)).toEqual({ at: "cell", rowId: acme, colId: "city" });
    const expanded = send(collapsed, { do: "setAllDetailsExpanded", path: null, areExpanded: true }).state;
    expect(cursorOf(expanded)).toEqual({ at: "cell", rowId: acme, colId: "city" });
    // Collapsing order 7 alone puts it on order 7, in the column it had among orders.
    expect(
      cursorOf(send(onLine, { do: "setDetailsExpanded", rowId: orderOfAcme("7"), isExpanded: false }).state),
    ).toEqual({
      at: "cell",
      rowId: orderOfAcme("7"),
      colId: "total",
    });
  });

  it("goes to the next order when a refresh drops its order, else the one before, else Acme", () => {
    const refreshed = (state: GridState, nodes: readonly RowNode[]) =>
      answer(refetchWhenShown(state, ordersOfAcme), ordersOfAcme, nodes).state;
    expect(cursorOf(refreshed(onOrder7, [order("6"), order("8")]))).toEqual({
      at: "cell",
      rowId: orderOfAcme("8"),
      colId: "total",
    });
    expect(cursorOf(refreshed(onOrder7, [order("6")]))).toEqual({
      at: "cell",
      rowId: orderOfAcme("6"),
      colId: "total",
    });
    // An order that comes back as a summary row is another row, of another namespace: the cursor does not land on it.
    expect(cursorOf(refreshed(onOrder7, [order("6"), order("8", "summary")]))).toEqual({
      at: "cell",
      rowId: orderOfAcme("6"),
      colId: "total",
    });
    expect(cursorOf(refreshed(onOrder7, []))).toEqual({ at: "cell", rowId: acme, colId: "city" });
    const onRow8 = send(onOrder7, { do: "moveCursor", to: { rowId: orderOfAcme("8") } }).state;
    expect(cursorOf(refreshed(onRow8, [order("6"), order("7"), order("8", "summary")]))).toEqual({
      at: "row",
      rowId: orderOfAcme("7"),
    });
  });

  it("goes to the next customer when a refresh of the customers drops the one above it, and to none when no customer is left", () => {
    const refreshed = (nodes: readonly RowNode[]) =>
      answer(refetchWhenShown(onOrder7, customers), customers, nodes).state;
    const withoutAcme = refreshed([customer("beta"), customer("gamma")]);
    expect(cursorOf(withoutAcme)).toEqual({ at: "cell", rowId: beta, colId: "city" });
    expect(brokenRules(withoutAcme)).toEqual([]);
    expect(cursorOf(refreshed([]))).toEqual({ at: "none" });
  });

  it("stays when the rows change around it", () => {
    const refreshed = answer(refetchWhenShown(onOrder7, customers), customers, [
      customer("gamma"),
      customer("acme"),
    ]).state;
    expect(cursorOf(refreshed)).toEqual(cursorOf(onOrder7));
  });
});

describe("disposing the grid", () => {
  it("lets go of every row and asks for nothing more, and refuses every later command", () => {
    const start = createLoadedGrid([order1, order2], true);
    const ended = send(start, { do: "dispose" });
    expect(ended.reply).toEqual({ ok: true });
    expect(select(ended.state, topics.grid()).life).toBe("disposed");
    expect(select(ended.state, topics.listedRows(ROOT))).toBeUndefined();
    expect(effectsOf(ended.state)).toEqual([]);

    const later: GridCommand[] = [
      { do: "refetchWhenShown", path: ROOT },
      { do: "setDetailsExpanded", rowId: order1Id, isExpanded: false },
      { do: "dispose" },
    ];
    for (const command of later) {
      const made = send(ended.state, command);
      expect(made.state).toBe(ended.state);
      expect(made.reply).toEqual({ ok: false, refusal: { why: "disposed" } });
    }
    const late = ticketOf(start, linesOf(start))!;
    expect(report(ended.state, late, { kind: "rowsFetched", nodes: [line] }).state).toBe(ended.state);
  });
});
