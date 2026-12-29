import { describe, expect, it } from "vitest";
import { isTopicCovered } from "../../../testing/covers";
import { brokenRules } from "../../../testing/valid";
import { select, topics } from "../../selectors";
import type { EffectResult, GridEffect, Ticket } from "../effects";
import { LevelPath, RowId, type ColId, type CommitResult, type RowKey, type RowNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridState,
  type GridStructure,
  type SourceAbilities,
} from "./index";

// Customers, whose orders can be written. The lines of an order cannot.
const structure: GridStructure = {
  rootLevelName: "customers",
  levels: {
    customers: { columns: [{ id: "name" }], childLevels: ["orders"] },
    orders: { columns: [{ id: "total" }, { id: "status" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const ABILITIES: SourceAbilities = { writableLevelNames: ["customers", "orders"] };

const customers = LevelPath.root("customers");
const orders = LevelPath.child(customers, "acme", "orders");
const linesOf7 = LevelPath.child(orders, "7", "lines");
const acme: RowNode = { rowKey: "acme", levelName: "customers", values: { name: "Acme" } };
const beta: RowNode = { rowKey: "beta", levelName: "customers", values: { name: "Beta" } };
const order = (rowKey: string, total: number, kind?: "summary"): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total, status: "open" },
  ...(kind && { kind }),
});
const order7 = RowId.createForEntity(orders, "7");

const send = (state: GridState, command: GridCommand) => transition(state, { kind: "command", command });
const report = (state: GridState, ticket: Ticket, result: EffectResult) =>
  transition(state, { kind: "result", ticket, result });

/** The one effect that `isWanted`, with its ticket, or undefined when there is none. */
function effectOut(state: GridState, isWanted: (effect: GridEffect) => boolean) {
  const found: { readonly ticket: Ticket; readonly effect: GridEffect }[] = [];
  state.effects.forEach((effect, ticket) => {
    if (isWanted(effect)) found.push({ ticket, effect });
  });
  expect(found.length).toBeLessThanOrEqual(1);
  return found[0];
}
const commitOut = (state: GridState) => effectOut(state, ({ kind }) => kind === "commit");
const fetchOutFor = (state: GridState, path: LevelPath) =>
  effectOut(state, (effect) => effect.kind === "fetch" && effect.path === path);

const answerFetch = (state: GridState, path: LevelPath, nodes: readonly RowNode[]) =>
  report(state, fetchOutFor(state, path)!.ticket, { kind: "rowsFetched", nodes }).state;
const answerCommit = (state: GridState, ...results: readonly CommitResult[]) =>
  report(state, commitOut(state)!.ticket, { kind: "commitAnswered", results });
const REFUSED: CommitResult = { kind: "refused", reason: "too low" };
const UNCLEAR: CommitResult = { kind: "unclear", reason: "timed out" };

const write = (state: GridState, rowKey: RowKey, values: Readonly<Record<ColId, unknown>>, path = orders) =>
  send(state, {
    do: "writeCells",
    path,
    cells: Object.entries(values).map(([colId, value]) => ({ rowKey, colId, value })),
  });
const cellOf7 = (state: GridState, colId = "total") => select(state, topics.cell(order7, colId))!.value;
const markOf7 = (state: GridState, colId = "total") => select(state, topics.cell(order7, colId))!.writeState;
const writeIdOf7 = (state: GridState, colId = "total") => select(state, topics.cell(order7, colId))!.writeId!;
const hasUnfinishedWrites = (state: GridState) => select(state, topics.grid()).hasUnfinishedWrites;

/** Acme is expanded with its two orders and a total of them. */
function ordersLoaded(): GridState {
  const rootLoaded = answerFetch(createGridState(structure, false, ABILITIES), customers, [acme, beta]);
  const shown = send(rootLoaded, {
    do: "setDetailsExpanded",
    rowId: RowId.createForEntity(customers, "acme"),
    isExpanded: true,
  }).state;
  return answerFetch(shown, orders, [order("7", 10), order("8", 30), order("sum", 40, "summary")]);
}
const loaded = ordersLoaded();

describe("writing a cell", () => {
  it("shows the value at once and asks the data source to save it, with the row as it was shown", () => {
    const written = write(loaded, "7", { total: 20 });
    expect(written.reply).toEqual({ ok: true });
    expect(cellOf7(written.state)).toBe(20);
    expect(markOf7(written.state)).toEqual({ status: "saving" });
    expect(isTopicCovered(written.invalidation, topics.cell(order7, "total"))).toBe(true);
    expect(commitOut(written.state)!.effect).toMatchObject({
      kind: "commit",
      path: orders,
      operations: [
        { kind: "set", rowKey: "7", colId: "total", value: 20, valuesBefore: { total: 10, status: "open" } },
      ],
    });
  });

  it("shows what the data source saved, which may be another value, and asks for nothing more", () => {
    const written = write(loaded, "7", { total: 20.004 }).state;
    const saved = answerCommit(written, { kind: "saved", value: { values: { total: 20, status: "checked" } } }).state;
    expect([cellOf7(saved), cellOf7(saved, "status")]).toEqual([20, "checked"]);
    expect(markOf7(saved)).toBeUndefined();
    expect(commitOut(saved)).toBeUndefined();
    expect(fetchOutFor(saved, orders)).toBeUndefined();
  });

  it("keeps the saved value when rows that were read before the save come after it", () => {
    const fetching = send(write(loaded, "7", { total: 20 }).state, { do: "refetchWhenShown", path: orders }).state;
    const saved = answerCommit(fetching, { kind: "saved" }).state;
    expect(cellOf7(answerFetch(saved, orders, [order("7", 10), order("8", 31)]))).toBe(20);
  });

  it("shows the saved values of a commit's rows beside the mark of the one that was refused", () => {
    const written = send(loaded, {
      do: "writeCells",
      path: orders,
      cells: ["7", "8"].map((rowKey) => ({ rowKey, colId: "total", value: 20.004 })),
    }).state;
    const saved: CommitResult = { kind: "saved", value: { values: { total: 20 } } };
    const { state } = answerCommit(written, saved, REFUSED);
    expect([cellOf7(state), markOf7(state)]).toEqual([20, undefined]);
    expect(select(state, topics.cell(RowId.createForEntity(orders, "8"), "total"))).toMatchObject({
      value: 20.004,
      writeState: { status: "refused" },
    });
  });

  it("shows what the answer says of its row's master row, the last word of it when the commit has several rows", () => {
    const written = send(loaded, {
      do: "writeCells",
      path: orders,
      cells: ["7", "8"].map((rowKey) => ({ rowKey, colId: "total", value: 20 })),
    }).state;
    const createSavedNaming = (name: string): CommitResult => ({ kind: "saved", value: { masterValues: { name } } });
    const { state } = answerCommit(written, createSavedNaming("Acme, 50"), createSavedNaming("Acme, 40"));
    expect(cellOf7(state)).toBe(20);
    expect(select(state, topics.cell(RowId.createForEntity(customers, "acme"), "name"))!.value).toBe("Acme, 40");
  });

  it("is unsaved work of the grid from the write until it is saved, and also when it failed", () => {
    expect(hasUnfinishedWrites(loaded)).toBe(false);
    const written = write(loaded, "7", { total: 20 });
    expect(hasUnfinishedWrites(written.state)).toBe(true);
    expect(isTopicCovered(written.invalidation, topics.grid())).toBe(true);
    const saved = answerCommit(written.state, { kind: "saved" });
    expect(hasUnfinishedWrites(saved.state)).toBe(false);
    expect(isTopicCovered(saved.invalidation, topics.grid())).toBe(true);
    expect(hasUnfinishedWrites(answerCommit(written.state, REFUSED).state)).toBe(true);
  });

  it("can be done in a level that is hidden", () => {
    const hidden = send(loaded, {
      do: "setDetailsExpanded",
      rowId: RowId.createForEntity(customers, "acme"),
      isExpanded: false,
    }).state;
    const written = write(hidden, "7", { total: 20 });
    expect(written.reply.ok).toBe(true);
    expect(commitOut(written.state)).toBeDefined();
  });
});

describe("a write that is refused as a command", () => {
  it("changes nothing, not even the cells that could be written, and says why", () => {
    const loadedWithLines = answerFetch(
      send(loaded, { do: "setDetailsExpanded", rowId: order7, isExpanded: true }).state,
      linesOf7,
      [{ rowKey: "a", levelName: "lines", values: { sku: "BEAN" } }],
    );
    const good = { rowKey: "7", colId: "total", value: 20 };
    const cases = [
      { why: "noSuchLevel", path: LevelPath.child(customers, "beta", "orders"), cells: [good] },
      { why: "noSuchRow", path: orders, cells: [good, { ...good, rowKey: "9" }] },
      { why: "noSuchColumn", path: orders, cells: [good, { ...good, colId: "sku" }] },
      { why: "notWritable", path: orders, cells: [good, { ...good, rowKey: "sum" }] },
      { why: "notWritable", path: linesOf7, cells: [{ rowKey: "a", colId: "sku", value: "TEA" }] },
    ];
    for (const { why, path, cells } of cases) {
      const made = send(loadedWithLines, { do: "writeCells", path, cells });
      expect(made.reply).toEqual({ ok: false, refusal: { why } });
      expect(made.state).toBe(loadedWithLines);
    }
  });

  it("is none when there are no cells, which writes nothing", () => {
    const made = send(loaded, { do: "writeCells", path: orders, cells: [] });
    expect(made.reply).toEqual({ ok: true });
    expect(commitOut(made.state)).toBeUndefined();
    expect(hasUnfinishedWrites(made.state)).toBe(false);
  });
});

describe("a save that fails", () => {
  it("leaves the value in its cell, marked, over rows that come later, until the cell is written again", () => {
    const refused = answerCommit(write(loaded, "7", { total: 5 }).state, REFUSED).state;
    const fetched = answerFetch(send(refused, { do: "refetchWhenShown", path: orders }).state, orders, [
      order("7", 11),
      order("8", 30),
    ]);
    for (const state of [refused, fetched]) {
      expect(cellOf7(state)).toBe(5);
      expect(markOf7(state)).toEqual({ status: "refused", reason: "too low" });
    }
    const saved = answerCommit(write(fetched, "7", { total: 20 }).state, { kind: "saved" }).state;
    expect(cellOf7(saved)).toBe(20);
    expect(markOf7(saved)).toBeUndefined();
  });

  it("leaves no mark when the user corrected the value while it was being saved, and the correction goes out next", () => {
    const corrected = write(write(loaded, "7", { total: 5 }).state, "7", { total: 20 }).state;
    expect(commitOut(corrected)!.effect).toMatchObject({ operations: [{ value: 5 }] });
    const refused = answerCommit(corrected, REFUSED);
    expect(refused.notices).toEqual([]);
    expect(cellOf7(refused.state)).toBe(20);
    expect(markOf7(refused.state)).toEqual({ status: "saving" });
    expect(commitOut(refused.state)!.effect).toMatchObject({ operations: [{ value: 20 }] });
  });

  it("fetches its list and those above it at once when it is unclear, and nothing when it is refused", () => {
    const written = write(loaded, "7", { total: 20 }).state;
    const unclear = answerCommit(written, UNCLEAR).state;
    expect(fetchOutFor(unclear, orders)).toBeDefined();
    expect(fetchOutFor(unclear, customers)).toBeDefined();
    expect(markOf7(unclear)).toEqual({ status: "unclear", reason: "timed out" });

    const refused = answerCommit(written, REFUSED).state;
    expect(fetchOutFor(refused, orders)).toBeUndefined();
  });
});

describe("a write that is cancelled", () => {
  it("shows the row's own value again, whether it failed or still waited to be sent, and is no longer unsaved work", () => {
    const refused = answerCommit(write(loaded, "7", { total: 5 }).state, REFUSED).state;
    const cancelled = send(refused, { do: "cancelWrite", path: orders, writeId: writeIdOf7(refused) });
    expect(cancelled.reply).toEqual({ ok: true });
    expect(cellOf7(cancelled.state)).toBe(10);
    expect(markOf7(cancelled.state)).toBeUndefined();
    expect(isTopicCovered(cancelled.invalidation, topics.cell(order7, "total"))).toBe(true);
    expect(hasUnfinishedWrites(cancelled.state)).toBe(false);

    const waiting = write(write(loaded, "8", { total: 31 }).state, "7", { total: 5 }).state;
    expect(commitOut(waiting)!.effect).toMatchObject({ operations: [{ rowKey: "8" }] });
    const takenBack = send(waiting, { do: "cancelWrite", path: orders, writeId: writeIdOf7(waiting) }).state;
    expect(cellOf7(takenBack)).toBe(10);
    expect(commitOut(answerCommit(takenBack, { kind: "saved" }).state)).toBeUndefined();
  });

  it("is refused while the data source has it, and when there is no such write", () => {
    const written = write(loaded, "7", { total: 20 }).state;
    const writeId = writeIdOf7(written);
    const cases = [
      { why: "writeSent", path: orders, writeId },
      { why: "noSuchWrite", path: orders, writeId: writeId + 1 },
      { why: "noSuchWrite", path: customers, writeId },
    ];
    for (const { why, ...named } of cases) {
      expect(send(written, { do: "cancelWrite", ...named }).reply).toEqual({ ok: false, refusal: { why } });
    }
  });
});

describe("a write that is retried", () => {
  it("is sent again with the same value, and is saved like any other", () => {
    const refused = answerCommit(write(loaded, "7", { total: 5 }).state, REFUSED).state;
    const retried = send(refused, { do: "retryWrite", path: orders, writeId: writeIdOf7(refused) });
    expect(retried.reply).toEqual({ ok: true });
    expect(cellOf7(retried.state)).toBe(5);
    expect(markOf7(retried.state)).toEqual({ status: "saving" });
    expect(isTopicCovered(retried.invalidation, topics.cell(order7, "total"))).toBe(true);
    expect(commitOut(retried.state)!.effect).toMatchObject({
      operations: [{ rowKey: "7", colId: "total", value: 5, valuesBefore: { total: 10, status: "open" } }],
    });
    const saved = answerCommit(retried.state, { kind: "saved" }).state;
    expect(cellOf7(saved)).toBe(5);
    expect(markOf7(saved)).toBeUndefined();
  });

  it("is refused unless it failed", () => {
    const written = write(loaded, "7", { total: 20 }).state;
    const waiting = write(written, "8", { total: 31 }).state;
    const idOf8 = select(waiting, topics.cell(RowId.createForEntity(orders, "8"), "total"))!.writeId!;
    for (const writeId of [writeIdOf7(waiting), idOf8]) {
      expect(send(waiting, { do: "retryWrite", path: orders, writeId }).reply).toEqual({
        ok: false,
        refusal: { why: "writeNotFailed" },
      });
    }
    const refused = answerCommit(written, REFUSED).state;
    const corrected = write(refused, "7", { total: 21 }).state;
    expect(send(corrected, { do: "retryWrite", path: orders, writeId: writeIdOf7(refused) }).reply).toEqual({
      ok: false,
      refusal: { why: "noSuchWrite" },
    });
  });
});

describe("a write whose level closes while it is saved", () => {
  /** Acme leaves the customers with the commit out, and its orders close. */
  const written = write(loaded, "7", { total: 5 }).state;
  const closed = answerFetch(send(written, { do: "refetchWhenShown", path: customers }).state, customers, [beta]);

  it("is still being saved, and its answer is taken", () => {
    expect(closed.rowsByLevel.has(orders)).toBe(false);
    expect(commitOut(closed)).toEqual(commitOut(written));
    const answered = answerCommit(closed, { kind: "saved" });
    expect(answered.notices).toMatchObject([
      { kind: "writeSaved", path: orders, saved: { rowKey: "7", values: { total: 5 } } },
    ]);
    const saved = answered.state;
    expect(commitOut(saved)).toBeUndefined();
    expect(hasUnfinishedWrites(saved)).toBe(false);
    expect(brokenRules(saved)).toEqual([]);
  });

  it("is on its cell again when it failed and the level comes back", () => {
    const refused = answerCommit(closed, REFUSED).state;
    const back = answerFetch(send(refused, { do: "refetchWhenShown", path: customers }).state, customers, [acme, beta]);
    const listed = answerFetch(back, orders, [order("7", 10)]);
    expect(cellOf7(listed)).toBe(5);
    expect(markOf7(listed)).toEqual({ status: "refused", reason: "too low" });
  });

  it("is among the failed writes, with its row as last shown, until it is retried or cancelled, though no level lists it", () => {
    const failed = answerCommit(closed, REFUSED);
    const failure = { status: "refused", reason: "too low" };
    const named = { path: orders, writeId: writeIdOf7(written) };
    expect(failed.notices).toMatchObject([
      { kind: "writeFailed", ...named, operation: { rowKey: "7", value: 5 }, failure },
    ]);
    expect(isTopicCovered(failed.invalidation, topics.failedWrites())).toBe(true);
    const entry = {
      ...named,
      kind: "set",
      rowKey: "7",
      colId: "total",
      value: 5,
      rowValues: { total: 10, status: "open" },
      failure,
    };
    expect(select(failed.state, topics.failedWrites())).toEqual([entry]);
    for (const act of ["retryWrite", "cancelWrite"] as const) {
      const acted = send(failed.state, { do: act, ...named });
      expect(select(acted.state, topics.failedWrites())).toEqual([]);
      expect(isTopicCovered(acted.invalidation, topics.failedWrites())).toBe(true);
    }
  });

  it("can be retried and cancelled while its level is closed", () => {
    const refused = answerCommit(closed, REFUSED).state;
    const named = { path: orders, writeId: writeIdOf7(written) };
    expect(commitOut(send(refused, { do: "retryWrite", ...named }).state)!.effect).toMatchObject({
      path: orders,
      operations: [{ value: 5 }],
    });
    const cancelled = send(refused, { do: "cancelWrite", ...named });
    expect(cancelled.reply).toEqual({ ok: true });
    expect(hasUnfinishedWrites(cancelled.state)).toBe(false);
  });
});
