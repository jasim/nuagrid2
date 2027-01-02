import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import type { GridEffect, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { NodeArrangement, NodeTable } from "../node-table";
import { OpenLevels, type GridStructure } from "../open-levels";
import { LevelPath, RowId, type CommitResult, type RowKey, type RowNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridRefusal,
  type GridState,
  type GridTransition,
} from "./index";

// Customers with orders with lines. Customers and orders take new rows and lines do not. An order's total and note are edited, and its status is not.
const edit = { startsOn: ["enter", "type", "doubleClick", "tab"] } as const;
const structure: GridStructure = {
  rootLevelName: "customers",
  levels: {
    customers: {
      columns: [{ id: "name", edit }],
      childLevels: ["orders"],
      options: { canCreateDrafts: true },
    },
    orders: {
      columns: [{ id: "total", edit }, { id: "note", edit }, { id: "status" }],
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
    },
    lines: { columns: [{ id: "sku", edit }], childLevels: [] },
  },
};
const customers = LevelPath.root("customers");
const orders = LevelPath.child(customers, "acme", "orders");
const linesOf7 = LevelPath.child(orders, "7", "lines");
const nodeOf = (levelName: string, rowKey: RowKey, values: RowNode["values"]): RowNode => ({
  rowKey,
  levelName,
  values,
});
const acme = nodeOf("customers", "acme", { name: "Acme" });
const beta = nodeOf("customers", "beta", { name: "Beta" });
const order = (rowKey: RowKey, total: number) => nodeOf("orders", rowKey, { total, note: "", status: "open" });
const lineA = nodeOf("lines", "a", { sku: "a" });
const orderId = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput): GridTransition {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });
/** The state after `commands`, none of which may be refused. */
function run(state: GridState, ...commands: readonly GridCommand[]): GridState {
  return commands.reduce((before, command) => {
    const made = send(before, command);
    expect(made.reply).toMatchObject({ ok: true });
    return made.state;
  }, state);
}
const refusalOf = (state: GridState, command: GridCommand): GridRefusal["why"] | undefined => {
  const { reply } = send(state, command);
  return reply.ok ? undefined : reply.refusal.why;
};

/** The one effect out that `isWanted`, with its ticket. */
function effectOut<Wanted extends GridEffect>(state: GridState, isWanted: (effect: GridEffect) => effect is Wanted) {
  const found: { readonly ticket: Ticket; readonly effect: Wanted }[] = [];
  state.effects.forEach((effect, ticket) => void (isWanted(effect) && found.push({ ticket, effect })));
  return found[0];
}
const isCommit = (effect: GridEffect) => effect.kind === "commit";
const commitOut = (state: GridState) => effectOut(state, isCommit)?.effect;
const answerCommit = (state: GridState, ...results: readonly CommitResult[]) =>
  step(state, {
    kind: "result",
    ticket: effectOut(state, isCommit)!.ticket,
    result: { kind: "commitAnswered", results },
  });
function answerFetch(state: GridState, path: LevelPath, nodes: readonly RowNode[] | NodeArrangement): GridState {
  const { ticket } = effectOut(
    state,
    (effect): effect is Extract<GridEffect, { kind: "fetch" }> => effect.kind === "fetch" && effect.path === path,
  )!;
  return step(state, { kind: "result", ticket, result: { kind: "rowsFetched", nodes } }).state;
}
const refetch = (state: GridState, path: LevelPath, nodes: readonly RowNode[] | NodeArrangement) =>
  answerFetch(run(state, { do: "refetchWhenShown", path }), path, nodes);
const REFUSED: CommitResult = { kind: "refused", reason: "too low" };
const SAVED: CommitResult = { kind: "saved" };
const savedAs = (node: RowNode): CommitResult => ({ kind: "saved", value: { node } });

const cursorIn = (state: GridState) => Cursor.locationOf(state.cursor);
const editIn = (state: GridState) => Cursor.editOf(state.cursor);
const rowsAt = (state: GridState, path = orders) => state.rowsByLevel.get(path)!;
const listed = (state: GridState, path = orders) => {
  const rows = rowsAt(state, path);
  return ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id, kind }) =>
    kind === "draft" ? "new" : RowId.rowKey(id),
  );
};
const entryKey = (state: GridState, path = orders) => ListedRows.entryRowKey(rowsAt(state, path))!;
const cell = (state: GridState, rowId: RowId, colId = "total") => select(state, topics.cell(rowId, colId))!;
const statusOf = (state: GridState, rowKey: RowKey) =>
  ListedRows.pendingRowAt(rowsAt(state), orderId(rowKey))?.state.status;
const draftsIn = (state: GridState, path = orders) =>
  DataSync.pendingAt(state.sync, path).drafts.map(({ values, state }) => ({ values, status: state.status }));

/** An editor open on `colId` of `rowKey`, holding `value`. */
function typeIn(state: GridState, rowKey: RowKey, value: unknown, colId = "total"): GridState {
  const opened = run(state, { do: "openEdit", at: { rowId: orderId(rowKey), colId }, start: { kind: "enter" } });
  return run(opened, {
    do: "reportEditValue",
    editId: editIn(opened)!.opened.editId,
    report: { kind: "value", value },
  });
}
const commitDown = (state: GridState): GridCommand => ({
  do: "commitEdit",
  editId: editIn(state)!.opened.editId,
  then: "down",
});
const DOWN = keyCommand("ArrowDown");
const UP = keyCommand("ArrowUp");
const remove = (...rowKeys: readonly RowKey[]): GridCommand => ({ do: "removeRows", path: orders, rowKeys });
const submit = (rowKey: RowKey): GridCommand => ({ do: "submitDraft", path: orders, rowKey });

/** Acme is expanded with orders 7 and 8, and order 7 with one line. */
const start = createGridState(structure, false, { writableLevelNames: ["customers", "orders"] });
const expand = (rowId: RowId) => ({ do: "setDetailsExpanded", rowId, isExpanded: true }) as const;
const rootLoaded = answerFetch(start, customers, [acme, beta]);
const ordersOpen = run(rootLoaded, expand(RowId.createForEntity(customers, "acme")));
const ordersLoaded = answerFetch(ordersOpen, orders, [order("7", 10), order("8", 30)]);
const loaded = answerFetch(run(ordersLoaded, expand(orderId("7"))), linesOf7, [lineA]);
/** A new order that the host added, and its key. */
const withNew = run(loaded, { do: "addDraft", path: orders, values: { total: 5 } });
const newKey = RowId.rowKey(ListedRows.between(rowsAt(withNew), 2, 3)[0]!.id);

describe("a new row typed into the entry row", () => {
  it("is sent when the cursor leaves it, is read-only until the answer, and is then the row the data source gave", () => {
    const entry = entryKey(loaded);
    const onEntry = run(loaded, { do: "moveCursor", to: { rowId: orderId("8"), colId: "total" } }, DOWN);
    expect(cursorIn(onEntry)).toEqual({ at: "cell", rowId: orderId(entry), colId: "total" });
    expect(cell(onEntry, orderId(entry))).toMatchObject({ value: undefined, isEditable: true });

    const typed = typeIn(onEntry, entry, 25);
    const left = run(typed, commitDown(typed));
    expect(listed(left)).toEqual(["7", "8", "new", "new"]);
    expect(entryKey(left)).not.toBe(entry);
    expect(cursorIn(left)).toEqual({ at: "cell", rowId: orderId(entryKey(left)), colId: "total" });
    expect(commitOut(left)).toMatchObject({ path: orders, operations: [{ kind: "insert", values: { total: 25 } }] });
    expect(commitOut(left)!.operations[0]).not.toHaveProperty("rowKey");
    expect(cell(left, orderId(entry))).toMatchObject({ value: 25, isEditable: false });
    expect(
      refusalOf(left, { do: "openEdit", at: { rowId: orderId(entry), colId: "note" }, start: { kind: "enter" } }),
    ).toBe("notEditable");

    const saved = answerCommit(left, savedAs(order("9", 25))).state;
    expect(listed(saved)).toEqual(["7", "8", "9", "new"]);
    expect(cell(saved, orderId("9"))).toMatchObject({ value: 25, isEditable: true });
    expect(cursorIn(saved)).toEqual(cursorIn(left));
    expect(draftsIn(saved)).toEqual([]);
  });

  it("takes every cell typed in it before the cursor leaves it as one save", () => {
    const entry = entryKey(loaded);
    const first = typeIn(loaded, entry, 25);
    const second = run(first, { do: "commitEdit", editId: editIn(first)!.opened.editId, then: "next" });
    expect(cursorIn(second)).toEqual({ at: "cell", rowId: orderId(entry), colId: "note" });
    expect(commitOut(second)).toBeUndefined();
    const left = run(typeIn(second, entry, "rush", "note"), UP);
    expect(commitOut(left)!.operations).toEqual([{ kind: "insert", values: { total: 25, note: "rush" } }]);
  });

  it("is not made by going to the entry row and leaving it, nor by an edit that is cancelled", () => {
    const typed = typeIn(loaded, entryKey(loaded), 25);
    const cancelled = run(typed, { do: "cancelEdit", editId: editIn(typed)!.opened.editId });
    const left = run(cancelled, UP);
    expect(listed(left)).toEqual(["7", "8", "new"]);
    expect(entryKey(left)).toBe(entryKey(loaded));
    expect(DataSync.hasUnfinishedWrites(left.sync)).toBe(false);
  });

  it("is made by a host's write to the entry row, and stays unsent until it is submitted", () => {
    const entry = entryKey(loaded);
    const written = run(loaded, {
      do: "writeCells",
      path: orders,
      cells: [{ rowKey: entry, colId: "status", value: "paid" }],
    });
    expect(listed(written)).toEqual(["7", "8", "new", "new"]);
    expect(draftsIn(written)).toEqual([{ values: { status: "paid" }, status: "editing" }]);
    expect(commitOut(written)).toBeUndefined();
    expect(commitOut(run(written, submit(entry)))).toBeDefined();
  });

  it("keeps its values and takes edits again when its save is refused, and is sent again only by a retry or a submit", () => {
    const entry = entryKey(loaded);
    const typed = typeIn(loaded, entry, 1);
    const refused = answerCommit(run(typed, commitDown(typed)), REFUSED).state;
    expect(draftsIn(refused)).toEqual([{ values: { total: 1 }, status: "refused" }]);
    const corrected = typeIn(run(refused, UP), entry, 25);
    const left = run(corrected, commitDown(corrected));
    expect(draftsIn(left)).toEqual([{ values: { total: 25 }, status: "refused" }]);
    expect(commitOut(left)).toBeUndefined();
    const [{ writeId }] = select(left, topics.failedWrites());
    for (const again of [submit(entry), { do: "retryWrite", path: orders, writeId } as const])
      expect(commitOut(run(left, again))!.operations).toEqual([{ kind: "insert", values: { total: 25 } }]);
  });
});

describe("the keys of new rows", () => {
  it("are never used twice: not in two levels, not after one is saved, and not when a level ends and comes back", () => {
    const keys: RowKey[] = [entryKey(loaded, customers), entryKey(loaded)];
    const typed = typeIn(loaded, entryKey(loaded), 25);
    const left = run(typed, commitDown(typed));
    keys.push(entryKey(left));
    const saved = answerCommit(left, savedAs(order("9", 25))).state;

    const added = [customers, orders].reduce((before, path) => {
      const { state, reply } = send(before, { do: "addDraft", path });
      keys.push(RowId.rowKey(reply.ok ? reply.rowId! : orderId("")));
      return state;
    }, saved);

    // With the cursor under Acme, an answer without Acme would leave it listed.
    const onBeta = run(added, { do: "moveCursor", to: { rowId: RowId.createForEntity(customers, "beta") } });
    const ended = refetch(onBeta, customers, [beta]);
    expect(OpenLevels.isOpen(ended.openLevels, orders)).toBe(false);
    const back = answerFetch(refetch(ended, customers, [acme, beta]), orders, [order("7", 10)]);
    keys.push(entryKey(back));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("a new row's save that is answered while the cursor is on it", () => {
  it("moves the cursor to the saved row's id, tells the host once, and moves it nowhere in between", () => {
    const entry = entryKey(loaded);
    const typed = typeIn(loaded, entry, 25);
    const onNew = run(run(typed, commitDown(typed)), UP);
    expect(cursorIn(onNew)).toEqual({ at: "cell", rowId: orderId(entry), colId: "total" });

    const made = answerCommit(onNew, savedAs(order("9", 25)));
    const location = { at: "cell", rowId: orderId("9"), colId: "total" };
    expect(cursorIn(made.state)).toEqual(location);
    expect(made.notices.filter(({ kind }) => kind === "cursorChanged")).toEqual([{ kind: "cursorChanged", location }]);
    expect(made.notices.filter(({ kind }) => kind === "dom")).toEqual([]);
    expect(cell(made.state, orderId("9")).isCursor).toBe(true);
  });

  it("moves it to the row it was on when two new rows are saved by one commit, both above the total", () => {
    const total: RowNode = { ...order("Total", 40), kind: "summary" };
    const withTotal = refetch(loaded, orders, [order("7", 10), order("8", 30), total]);
    const added = run(
      withTotal,
      { do: "addDraft", path: orders, values: { total: 5 } },
      { do: "addDraft", path: orders, values: { total: 6 } },
    );
    const [first, second] = DataSync.pendingAt(added.sync, orders).drafts.map(({ rowKey }) => rowKey);
    // Both wait while an edit of another row is saved, and then go together.
    const waiting = run(
      added,
      { do: "writeCells", path: orders, cells: [{ rowKey: "7", colId: "total", value: 11 }] },
      { do: "moveCursor", to: { rowId: orderId(second), colId: "total" } },
      submit(first),
      submit(second),
    );
    const sent = answerCommit(waiting, SAVED).state;
    expect(commitOut(sent)?.operations).toMatchObject([{ values: { total: 5 } }, { values: { total: 6 } }]);

    const made = answerCommit(sent, savedAs(order("9", 5)), savedAs(order("10", 6)));
    expect(listed(made.state)).toEqual(["7", "8", "9", "10", "new", "Total"]);
    const location = { at: "cell", rowId: orderId("10"), colId: "total" };
    expect(made.notices.filter(({ kind }) => kind === "cursorChanged")).toEqual([{ kind: "cursorChanged", location }]);
  });

  it("does so when a refresh read the saved row before the answer came", () => {
    const submitted = run(withNew, { do: "moveCursor", to: { rowId: orderId(newKey) } }, submit(newKey));
    const refreshed = refetch(submitted, orders, [order("7", 10), order("9", 5), order("8", 30)]);
    expect(listed(refreshed)).toEqual(["7", "9", "8", "new", "new"]);
    const saved = answerCommit(refreshed, savedAs(order("9", 5))).state;
    expect(listed(saved)).toEqual(["7", "9", "8", "new"]);
    expect(cursorIn(saved)).toEqual({ at: "row", rowId: orderId("9") });
  });

  it("moves the cursor to the row beside it, once, when the data source's filter leaves the saved row out", () => {
    const table = NodeTable.create([order("7", 10), order("8", 30)]);
    if (!table.ok) throw new Error(table.problem);
    const isLarge = ({ values }: RowNode) => Number(values.total) >= 10;
    const filtered = refetch(loaded, orders, NodeArrangement.arrange(table.table, { isIncluded: isLarge }));
    const typed = typeIn(filtered, entryKey(filtered), 1);
    const onNew = run(run(typed, commitDown(typed)), UP);
    expect(listed(onNew)).toEqual(["7", "8", "new", "new"]);

    const made = answerCommit(onNew, savedAs(order("9", 1)));
    expect(listed(made.state)).toEqual(["7", "8", "new"]);
    const location = { at: "cell", rowId: orderId(entryKey(made.state)), colId: "total" };
    expect(cursorIn(made.state)).toEqual(location);
    expect(made.notices.filter(({ kind }) => kind === "cursorChanged")).toEqual([{ kind: "cursorChanged", location }]);
  });

  it("opens the levels under the saved row when rows start expanded", () => {
    const state = answerFetch(createGridState(structure, true, { writableLevelNames: ["customers"] }), customers, []);
    const added = send(state, { do: "addDraft", path: customers, values: { name: "Cara" } });
    const rowId = added.reply.ok ? added.reply.rowId! : undefined;
    const sent = run(added.state, { do: "submitDraft", path: customers, rowKey: RowId.rowKey(rowId!) });
    const saved = answerCommit(sent, savedAs(nodeOf("customers", "cara", { name: "Cara" }))).state;
    expect(OpenLevels.isOpen(saved.openLevels, LevelPath.child(customers, "cara", "orders"))).toBe(true);
  });
});

describe("an edit in the entry row", () => {
  it("stays open while a refresh replaces the rows above it, and its commit then makes a new row above another entry row", () => {
    const entry = entryKey(loaded);
    const typed = typeIn(loaded, entry, 25);
    const refreshed = refetch(typed, orders, [order("8", 30)]);
    expect(editIn(refreshed)).toEqual(editIn(typed));
    const committed = run(refreshed, { do: "commitEdit", editId: editIn(typed)!.opened.editId });
    expect(listed(committed)).toEqual(["8", "new", "new"]);
    expect(cell(committed, orderId(entry)).value).toBe(25);
    expect(entryKey(committed)).not.toBe(entry);
  });

  it("is committed when its rows are hidden, and the level then lists the new row and another entry row", () => {
    const entry = entryKey(loaded);
    const typed = typeIn(loaded, entry, 25);
    const collapsed = run(typed, {
      do: "setDetailsExpanded",
      rowId: RowId.createForEntity(customers, "acme"),
      isExpanded: false,
    });
    expect(editIn(collapsed)).toBeNull();
    expect(listed(collapsed)).toEqual(["7", "8", "new", "new"]);
    expect(cell(collapsed, orderId(entry)).value).toBe(25);
    expect(entryKey(collapsed)).not.toBe(entry);
    expect(commitOut(collapsed)!.operations).toEqual([{ kind: "insert", values: { total: 25 } }]);
  });

  it("is committed when its level ends, and the new row that makes is sent; a new row with nothing typed in it is dropped", () => {
    const typed = typeIn(withNew, entryKey(withNew), 25);
    const removing = run(typed, { do: "removeRows", path: customers, rowKeys: ["acme"] });
    const ended = answerCommit(removing, SAVED).state;
    expect(OpenLevels.isOpen(ended.openLevels, orders)).toBe(false);
    expect(commitOut(ended)).toMatchObject({ path: orders, operations: [{ kind: "insert", values: { total: 25 } }] });
    expect(draftsIn(ended)).toEqual([{ values: { total: 25 }, status: "saving" }]);
    // It is refused, and is there still when the level opens again.
    const refused = answerCommit(ended, REFUSED).state;
    const reopened = answerFetch(refetch(refused, customers, [acme, beta]), orders, []);
    expect(listed(reopened)).toEqual(["new", "new"]);
    expect(draftsIn(reopened)).toEqual([{ values: { total: 25 }, status: "refused" }]);
  });
});

describe("a new row that the host adds", () => {
  it("is sent when its level ends if a cell of it was written, though the cursor was never on it", () => {
    const written = run(withNew, {
      do: "writeCells",
      path: orders,
      cells: [{ rowKey: newKey, colId: "total", value: 25 }],
    });
    expect(commitOut(written)).toBeUndefined();
    const ended = refetch(written, customers, [beta]);
    expect(commitOut(ended)).toMatchObject({ path: orders, operations: [{ kind: "insert", values: { total: 25 } }] });
  });

  it("has its id in the reply, stays when the cursor leaves it with nothing typed, and is sent by a submit with a promise", () => {
    const added = send(loaded, { do: "addDraft", path: orders });
    expect(added.reply).toEqual({ ok: true, rowId: orderId(newKey) });
    const left = run(added.state, { do: "moveCursor", to: { rowId: orderId(newKey) } }, UP);
    expect(listed(left)).toEqual(["7", "8", "new", "new"]);
    expect(commitOut(left)).toBeUndefined();

    const submitted = send(left, submit(newKey));
    expect(submitted.reply).toEqual({ ok: true, promiseId: 1 });
    expect(answerCommit(submitted.state, savedAs(order("9", 0))).notices).toContainEqual({
      kind: "promiseEnded",
      promiseId: 1,
      outcome: "saved",
    });
    expect(answerCommit(submitted.state, REFUSED).notices).toContainEqual({
      kind: "promiseEnded",
      promiseId: 1,
      outcome: "refused",
    });
  });

  it("is sent with a value that is of no column", () => {
    const added = run(loaded, { do: "addDraft", path: orders, values: { total: 5, parentKey: "7" } }, submit(newKey));
    expect(commitOut(added)!.operations).toEqual([{ kind: "insert", values: { total: 5, parentKey: "7" } }]);
  });
});

describe("removing a row", () => {
  const onLine = run(loaded, { do: "moveCursor", to: { rowId: RowId.createForEntity(linesOf7, "a"), colId: "sku" } });

  it("keeps it listed and marked until that is saved, and then closes its levels and moves the cursor off once", () => {
    const { state: removing, reply } = send(onLine, remove("7"));
    expect(reply).toEqual({ ok: true, promiseIds: [1] });
    expect(listed(removing)).toEqual(["7", "8", "new"]);
    expect(statusOf(removing, "7")).toBe("saving");
    expect(cell(removing, orderId("7")).isEditable).toBe(false);
    expect(cursorIn(removing)).toEqual(cursorIn(onLine));

    const removed = answerCommit(removing, SAVED);
    expect(listed(removed.state)).toEqual(["8", "new"]);
    expect(OpenLevels.isOpen(removed.state.openLevels, linesOf7)).toBe(false);
    expect(cursorIn(removed.state)).toMatchObject({ rowId: orderId("8") });
    expect(removed.notices.filter(({ kind }) => kind === "cursorChanged")).toHaveLength(1);
    expect(removed.notices).toContainEqual({ kind: "promiseEnded", promiseId: 1, outcome: "saved" });
  });

  it("takes a hundred rows out by one commit, and moves the cursor once, past all of them", () => {
    const rowKeys = Array.from({ length: 100 }, (_, index) => `r${index}`);
    const nodes = [order("first", 1), ...rowKeys.map((rowKey) => order(rowKey, 2)), order("last", 3)];
    const removing = run(
      refetch(loaded, orders, nodes),
      { do: "moveCursor", to: { rowId: orderId("r3"), colId: "total" } },
      remove(...rowKeys),
    );
    expect(commitOut(removing)).toMatchObject({ operations: rowKeys.map((rowKey) => ({ kind: "remove", rowKey })) });

    const removed = answerCommit(removing, ...rowKeys.map(() => SAVED));
    expect(listed(removed.state)).toEqual(["first", "last", "new"]);
    expect(cursorIn(removed.state)).toMatchObject({ rowId: orderId("last") });
    expect(removed.notices.filter(({ kind }) => kind === "cursorChanged")).toHaveLength(1);
    expect(commitOut(removed.state)).toBeUndefined();
  });

  it("leaves it as it was, marked and editable, when that is refused, with nothing fetched, and a cancel takes the mark away", () => {
    const refused = answerCommit(run(loaded, remove("7")), REFUSED).state;
    expect(listed(refused)).toEqual(["7", "8", "new"]);
    expect(statusOf(refused, "7")).toBe("refused");
    expect(cell(refused, orderId("7"))).toMatchObject({ value: 10, isEditable: true });
    expect(effectOut(refused, (effect): effect is GridEffect => effect.kind === "fetch")).toBeUndefined();
    const [{ writeId }] = select(refused, topics.failedWrites());
    expect(statusOf(run(refused, { do: "cancelWrite", path: orders, writeId }), "7")).toBeUndefined();
  });

  it("drops a new row that is not being saved at once, and its promise has ended by then", () => {
    const { state, reply, notices } = send(withNew, remove(newKey, "8", newKey));
    expect(reply).toEqual({ ok: true, promiseIds: [1, 2] });
    expect(notices).toEqual([{ kind: "promiseEnded", promiseId: 1, outcome: "cancelled" }]);
    expect(listed(state)).toEqual(["7", "8", "new"]);
    expect(statusOf(state, "8")).toBe("saving");
  });

  /** Acme's order 7 is written, and Acme is removed or drops out of a refresh while that is out. */
  const writing = run(loaded, {
    do: "writeCells",
    path: orders,
    cells: [{ rowKey: "7", colId: "total", value: 20 }],
  });
  it.each([
    ["a refresh", (state: GridState) => refetch(state, customers, [beta]), REFUSED],
    [
      "a saved remove",
      (state: GridState) => {
        const removing = run(state, { do: "removeRows", path: customers, rowKeys: ["acme"] });
        return answerCommit(answerCommit(removing, REFUSED).state, SAVED).state;
      },
      null,
    ],
  ])("keeps the writes below a row that leaves by %s", (_way, takeAcmeAway, answer) => {
    const without = takeAcmeAway(writing);
    expect(listed(without, customers)).toEqual(["beta", "new"]);
    expect(OpenLevels.isOpen(without.openLevels, orders)).toBe(false);
    expect(OpenLevels.isOpen(without.openLevels, linesOf7)).toBe(false);
    const answered = answer ? answerCommit(without, answer).state : without;
    expect(select(answered, topics.failedWrites())).toMatchObject([{ path: orders }]);
  });
});

describe("a command about a new or removed row", () => {
  const submitted = run(withNew, submit(newKey));
  const removing = run(loaded, remove("7"));
  const NO_LEVEL = LevelPath.child(customers, "beta", "orders");
  const write = (path: LevelPath, rowKey: RowKey): GridCommand => ({
    do: "writeCells",
    path,
    cells: [{ rowKey, colId: "total", value: 1 }],
  });
  const cases: readonly [string, GridState, GridCommand, GridRefusal["why"]][] = [
    ["a new row in a level that is not open", loaded, { do: "addDraft", path: NO_LEVEL }, "noSuchLevel"],
    ["a new row in a level that takes none", loaded, { do: "addDraft", path: linesOf7 }, "notWritable"],
    ["a submit in a level that is not open", loaded, { do: "submitDraft", path: NO_LEVEL, rowKey: "7" }, "noSuchLevel"],
    ["a submit of a row that is not there", loaded, submit("99"), "noSuchRow"],
    ["a submit of a saved row", loaded, submit("7"), "notADraft"],
    ["a submit of the entry row", loaded, submit(entryKey(loaded)), "notADraft"],
    ["a submit of a row being saved", submitted, submit(newKey), "rowBeingSaved"],
    ["a write to a new row being saved", submitted, write(orders, newKey), "rowBeingSaved"],
    ["a write to a row being removed", removing, write(orders, "7"), "rowBeingSaved"],
    ["a remove in a level that is not open", loaded, { do: "removeRows", path: NO_LEVEL, rowKeys: [] }, "noSuchLevel"],
    [
      "a remove in a level that cannot be written",
      loaded,
      { do: "removeRows", path: linesOf7, rowKeys: ["a"] },
      "notWritable",
    ],
    ["a remove of a row that is not there", loaded, remove("7", "99"), "noSuchRow"],
    ["a remove of the entry row", loaded, remove(entryKey(loaded)), "notWritable"],
    ["a remove of a new row being saved", submitted, remove(newKey), "rowBeingSaved"],
    ["a second remove of a row being removed", removing, remove("8", "7"), "rowBeingSaved"],
  ];
  it.each(cases)("is refused for %s", (_what, state, command, why) => {
    expect(refusalOf(state, command)).toBe(why);
  });

  it("moves the cursor from the last row past the entry row to the total, and back", () => {
    const total: RowNode = { ...order("sum", 10), kind: "summary" };
    const ending = refetch(loaded, orders, [order("7", 10), order("8", 30), total]);
    expect(listed(ending)).toEqual(["7", "8", "new", "sum"]);
    const on8 = run(ending, { do: "moveCursor", to: { rowId: orderId("8"), colId: "total" } });
    const entryRowId = orderId(entryKey(ending));
    const totalId = RowId.create(orders, "summary", "sum");
    const down = run(on8, DOWN);
    const past = run(down, DOWN);
    const back = run(past, UP);
    expect([down, past, back].map(cursorIn)).toMatchObject([
      { rowId: entryRowId },
      { rowId: totalId },
      { rowId: entryRowId },
    ]);
  });

  it("goes above a new total as the row does that is listed only for the cursor", () => {
    const total: RowNode = { ...order("sum", 10), kind: "summary" };
    const on8 = run(loaded, { do: "moveCursor", to: { rowId: orderId("8"), colId: "total" } });
    // The answer leaves out the row that the cursor is on, and is the first to have a total.
    expect(listed(refetch(on8, orders, [order("7", 10), total]))).toEqual(["7", "8", "new", "sum"]);
  });

  it("goes above the blank line and the total that end a level, and so does the row once it is saved", () => {
    const blank: RowNode = { rowKey: "gap", levelName: "orders", kind: "static", values: {} };
    const total: RowNode = { ...order("sum", 10), kind: "summary" };
    const ending = refetch(loaded, orders, [order("7", 10), blank, total]);
    expect(listed(ending)).toEqual(["7", "new", "gap", "sum"]);
    const added = run(ending, { do: "addDraft", path: orders, values: { total: 5 } });
    const [{ rowKey }] = DataSync.pendingAt(added.sync, orders).drafts;
    const saved = answerCommit(run(added, submit(rowKey)), savedAs(order("9", 5))).state;
    expect(listed(saved)).toEqual(["7", "9", "new", "gap", "sum"]);
  });

  it("is refused for a remove of a summary row, which is no row of the data", () => {
    const withTotal = refetch(loaded, orders, [order("7", 10), { ...order("sum", 10), kind: "summary" }]);
    expect(refusalOf(withTotal, remove("sum"))).toBe("notWritable");
  });

  it("takes no new rows where the data source cannot write the level", () => {
    const readOnly = answerFetch(createGridState(structure, false, { writableLevelNames: [] }), customers, [acme]);
    expect(listed(readOnly, customers)).toEqual(["acme"]);
    expect(refusalOf(readOnly, { do: "addDraft", path: customers })).toBe("notWritable");
  });
});

describe("the view of a row", () => {
  const rowIn = (state: GridState, rowKey: RowKey) => select(state, topics.row(orderId(rowKey)))!;

  it("has a new row's values as its source, and says how its save stands and which write that is", () => {
    const entry = rowIn(loaded, entryKey(loaded));
    expect(entry).toMatchObject({ kind: "draft", source: { values: {}, writeId: null }, canExpandDetails: false });
    expect(entry.writeState).toBeUndefined();
    const unsent = rowIn(withNew, newKey);
    expect([unsent.kind, unsent.writeState, unsent.writeId]).toEqual(["draft", undefined, undefined]);

    const saving = run(withNew, submit(newKey));
    expect(rowIn(saving, newKey).writeState).toEqual({ status: "saving" });
    const failed = answerCommit(saving, REFUSED).state;
    expect(rowIn(failed, newKey)).toMatchObject({
      writeState: { status: "refused", reason: "too low" },
      writeId: select(failed, topics.failedWrites())[0]!.writeId,
    });
    expect(select(loaded, topics.level(orders))!.rowCount).toBe(3); // Two orders and the entry row.
  });

  it("has the node of a row that is to be removed, unchanged, and says how its remove stands", () => {
    const { source } = rowIn(loaded, "7");
    const removing = run(loaded, remove("7"));
    expect(rowIn(removing, "7")).toMatchObject({ kind: "record", writeState: { status: "saving" } });
    expect(rowIn(removing, "7").source).toBe(source);
    const refused = answerCommit(removing, REFUSED).state;
    const { writeState, writeId } = rowIn(refused, "7");
    expect(writeState).toEqual({ status: "refused", reason: "too low" });
    expect(rowIn(run(refused, { do: "cancelWrite", path: orders, writeId: writeId! }), "7")).toEqual(
      rowIn(loaded, "7"),
    );
  });
});

describe("an edit open in a row that is submitted or removed", () => {
  const typed = typeIn(withNew, newKey, 25);
  const unparsed = run(typed, {
    do: "reportEditValue",
    editId: editIn(typed)!.opened.editId,
    report: { kind: "unparsed" },
  });

  it("is committed into what a submit sends, and keeps the row from being sent when it cannot be parsed", () => {
    const submitted = run(typed, submit(newKey));
    expect(editIn(submitted)).toBeNull();
    expect(commitOut(submitted)!.operations).toEqual([{ kind: "insert", values: { total: 25 } }]);
    expect(refusalOf(unparsed, submit(newKey))).toBe("editUnparsed");
    // In the entry row, what was typed is what makes it a new row.
    const inEntryRow = typeIn(loaded, entryKey(loaded), 25);
    expect(commitOut(run(inEntryRow, submit(entryKey(loaded))))).toBeDefined();
  });

  it("is cancelled by a remove of its row, and kept by what names another", () => {
    const removed = run(unparsed, remove(newKey));
    expect(editIn(removed)).toBeNull();
    expect(listed(removed)).toEqual(["7", "8", "new"]);
    expect(editIn(run(typeIn(loaded, "7", 25), remove("7")))).toBeNull();
    for (const command of [remove("7"), { do: "addDraft", path: orders } as const])
      expect(editIn(run(typed, command))).toEqual(editIn(typed));
  });

  it("is committed by a retry of its new row's save, and cancelled by a retry of its row's remove or a cancel of its new row", () => {
    const failedNew = answerCommit(run(withNew, submit(newKey)), REFUSED).state;
    const failedRemove = answerCommit(run(loaded, remove("7")), REFUSED).state;
    const act = (state: GridState, action: "retryWrite" | "cancelWrite"): GridState =>
      run(state, { do: action, path: orders, writeId: select(state, topics.failedWrites())[0]!.writeId });

    const retried = act(typeIn(failedNew, newKey, 25), "retryWrite");
    expect(editIn(retried)).toBeNull();
    expect(commitOut(retried)!.operations).toEqual([{ kind: "insert", values: { total: 25 } }]);
    const cancelled = act(typeIn(failedNew, newKey, 25), "cancelWrite");
    expect(editIn(cancelled)).toBeNull();
    expect(draftsIn(cancelled)).toEqual([]);
    const removing = act(typeIn(failedRemove, "7", 25), "retryWrite");
    expect(editIn(removing)).toBeNull();
    expect(cell(removing, orderId("7")).value).toBe(10);
    // The remove is taken back, and the row takes the edit as before.
    expect(editIn(act(typeIn(failedRemove, "7", 25), "cancelWrite"))).not.toBeNull();
  });
});
