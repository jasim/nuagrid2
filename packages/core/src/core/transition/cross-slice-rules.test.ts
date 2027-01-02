// The rules by which one slice of `GridState` follows a change in another.
//
// The slices (`rowsByLevel`, `cursor`, `selectedRowIds`, `sync`, the two expansions and `openLevels`) do not import
// each other, so `grid-draft.ts` holds every rule that is about two of them. This file is the list of those rules. Each rule has
// one short example here, and its group names the function in `grid-draft.ts` that holds it. The other test files of
// this directory tell longer stories of the same features.
//
// Several of these rules decide which of two things comes first, and the result does not show which one did unless
// a test looks for it. For example, leaving a new row sends it, and a cancel of that row has to come before that.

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
import { LevelPath, RowId, type CommitResult, type LevelRow, type RowKey, type RowNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "./index";

// Customers with orders with lines. Customers and orders are written and take new rows, and lines are only read. An
// order's total and note are edited, and its status is not. Every cell of a closed order is locked. Orders can stand
// under one another.
const edit = {
  startsOn: ["enter", "type", "doubleClick", "tab"] as const,
  canEdit: (row: LevelRow) => row.values.status !== "closed",
};
const structure: GridStructure = {
  rootLevelName: "customers",
  levels: {
    customers: { columns: [{ id: "name", edit }], childLevels: ["orders"], options: { canCreateDrafts: true } },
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
const acmeId = RowId.createForEntity(customers, "acme");
const betaId = RowId.createForEntity(customers, "beta");
const orderId = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);
const lineId = RowId.createForEntity(linesOf7, "a");
const customer = (rowKey: RowKey): RowNode => ({ rowKey, levelName: "customers", values: { name: rowKey } });
const order = (rowKey: RowKey, total: number, part: Partial<RowNode> = {}): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total, note: "", status: "open" },
  ...part,
});
const closed = (node: RowNode): RowNode => ({ ...node, values: { ...node.values, status: "closed" } });
const line: RowNode = { rowKey: "a", levelName: "lines", values: { sku: "a" } };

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

/** The ticket of the one effect out that `isWanted`, or undefined when there is none. */
function ticketOf(state: GridState, isWanted: (effect: GridEffect) => boolean): Ticket | undefined {
  const tickets: Ticket[] = [];
  state.effects.forEach((effect, ticket) => void (isWanted(effect) && tickets.push(ticket)));
  expect(tickets.length).toBeLessThanOrEqual(1);
  return tickets[0];
}
const isFetchOut = (state: GridState, path: LevelPath) =>
  ticketOf(state, (effect) => effect.kind === "fetch" && effect.path === path) !== undefined;
function answerFetch(state: GridState, path: LevelPath, nodes: readonly RowNode[] | NodeArrangement): GridState {
  const ticket = ticketOf(state, (effect) => effect.kind === "fetch" && effect.path === path)!;
  return step(state, { kind: "result", ticket, result: { kind: "rowsFetched", nodes } }).state;
}
/** The rows of `path` are read again, and are `nodes`. */
const refetch = (state: GridState, path: LevelPath, nodes: readonly RowNode[] | NodeArrangement) =>
  answerFetch(run(state, { do: "refetchWhenShown", path }), path, nodes);
/** What the commit that is out asks the data source to do, or undefined when none is out. */
function commitOut(state: GridState) {
  let operations: readonly unknown[] | undefined;
  state.effects.forEach((effect) => void (effect.kind === "commit" && (operations = effect.operations)));
  return operations;
}
const answerCommit = (state: GridState, result: CommitResult) =>
  step(state, {
    kind: "result",
    ticket: ticketOf(state, ({ kind }) => kind === "commit")!,
    result: { kind: "commitAnswered", results: [result] },
  });
const SAVED: CommitResult = { kind: "saved" };
const REFUSED: CommitResult = { kind: "refused", reason: "too low" };
const savedAs = (node: RowNode): CommitResult => ({ kind: "saved", value: { node } });

const cursorIn = (state: GridState) => Cursor.locationOf(state.cursor);
const editIn = (state: GridState) => Cursor.editOf(state.cursor);
const rowsAt = (state: GridState, path: LevelPath) => state.rowsByLevel.get(path)!;
/** The keys of the listed rows of `path`, with "new" for a new row and for the entry row, which is the last. */
const listed = (state: GridState, path = orders) =>
  ListedRows.between(rowsAt(state, path), 0, ListedRows.count(rowsAt(state, path))).map(({ id, kind }) =>
    kind === "draft" ? "new" : RowId.rowKey(id),
  );
const entryKey = (state: GridState) => ListedRows.entryRowKey(rowsAt(state, orders))!;
const totalOf = (state: GridState, rowKey: RowKey) => select(state, topics.cell(orderId(rowKey), "total"))!.value;
/** The total that waits to be saved for an order, though its level may have closed. */
const totalToSave = (state: GridState, rowKey: RowKey) =>
  DataSync.pendingAt(state.sync, orders).cells.get(rowKey)?.get("total")?.value;
/** The new orders that are not saved yet, with how the save of each stands. */
const newOrders = (state: GridState) =>
  DataSync.pendingAt(state.sync, orders).drafts.map(({ values, state }) => ({ values, status: state.status }));
const isOpen = (state: GridState, path: LevelPath) => OpenLevels.isOpen(state.openLevels, path);

const cursorTo = (rowId: RowId, colId?: string): GridCommand => ({ do: "moveCursor", to: { rowId, colId } });
const setDetails = (rowId: RowId, isExpanded: boolean): GridCommand => ({
  do: "setDetailsExpanded",
  rowId,
  isExpanded,
});
const remove = (path: LevelPath, rowKey: RowKey): GridCommand => ({ do: "removeRows", path, rowKeys: [rowKey] });
const writeTotal = (rowKey: RowKey, value: number): GridCommand => ({
  do: "writeCells",
  path: orders,
  cells: [{ rowKey, colId: "total", value }],
});
/** An editor open on the total of the order `rowKey`, holding `value`. */
function typeIn(state: GridState, rowKey: RowKey, value: unknown): GridState {
  const opened = run(state, {
    do: "openEdit",
    at: { rowId: orderId(rowKey), colId: "total" },
    start: { kind: "enter" },
  });
  return run(opened, {
    do: "reportEditValue",
    editId: editIn(opened)!.opened.editId,
    report: { kind: "value", value },
  });
}
const commitEdit = (state: GridState, then?: "down"): GridCommand => ({
  do: "commitEdit",
  editId: editIn(state)!.opened.editId,
  ...(then && { then }),
});
const UP = keyCommand("ArrowUp");

/** Acme and Beta. Acme is expanded with orders 7 and 8, and order 7 with one line. */
const loaded = (() => {
  const start = createGridState(structure, false, { writableLevelNames: ["customers", "orders"] });
  const rootLoaded = answerFetch(start, customers, [customer("acme"), customer("beta")]);
  const ordersLoaded = answerFetch(run(rootLoaded, setDetails(acmeId, true)), orders, [order("7", 10), order("8", 30)]);
  return answerFetch(run(ordersLoaded, setDetails(orderId("7"), true)), linesOf7, [line]);
})();

// ============================================================================
// The cursor follows the rows (`findCursorRelocation`)
// ============================================================================

describe("the cursor, when a save or an answer takes away its row or a row above it", () => {
  it("goes to the next row, else to the one before, else to the row its level is under", () => {
    const onOrder7 = run(loaded, cursorTo(orderId("7"), "note"));
    const removed = answerCommit(run(onOrder7, remove(orders, "7")), SAVED).state;
    expect(cursorIn(removed)).toEqual({ at: "cell", rowId: orderId("8"), colId: "note" });

    // Lines are only read, so an answer without the cursor's line takes the line away.
    const lineB: RowNode = { rowKey: "b", levelName: "lines", values: { sku: "b" } };
    const onLineB = run(
      refetch(loaded, linesOf7, [line, lineB]),
      cursorTo(RowId.createForEntity(linesOf7, "b"), "sku"),
    );
    expect(cursorIn(refetch(onLineB, linesOf7, [line]))).toEqual({ at: "cell", rowId: lineId, colId: "sku" });
    expect(cursorIn(refetch(onLineB, linesOf7, []))).toMatchObject({ rowId: orderId("7") });
  });

  it("goes to the row beside the one above it, when that one is removed and its levels end", () => {
    const onLine = run(loaded, cursorTo(lineId, "sku"));
    const withoutAcme = answerCommit(run(onLine, remove(customers, "acme")), SAVED).state;
    expect(isOpen(withoutAcme, orders)).toBe(false);
    expect(cursorIn(withoutAcme)).toMatchObject({ rowId: betaId });
  });

  it("goes to the collapsed row that hides the row it would go to, and expands nothing", () => {
    // Order 9 is under order 8, and order 10 under the report. Both of those are collapsed.
    const [nine, ten] = [order("9", 5, { depth: 1 }), order("10", 5, { depth: 1 })];
    const tree = refetch(loaded, orders, [order("8", 30), nine, order("report", 40), ten]);
    const collapsed = run(
      tree,
      { do: "setRowExpanded", rowId: orderId("8"), isExpanded: false },
      { do: "setRowExpanded", rowId: orderId("report"), isExpanded: false },
    );
    // The report is closed now and cannot be edited, so an answer without it takes it away.
    const locked = refetch(collapsed, orders, [order("8", 30), nine, closed(order("report", 40)), ten]);
    const onReport = run(locked, cursorTo(orderId("report"), "status"));

    // The next row is order 10, which is under order 8 from now on.
    const moved = refetch(onReport, orders, [order("8", 30), nine, ten]);
    expect(cursorIn(moved)).toEqual({ at: "cell", rowId: orderId("8"), colId: "status" });
    expect(listed(moved)).toEqual(["8", "new"]);
  });
});

// ============================================================================
// The writes follow the cursor (`endOpenEdit`, in `relocateCursorTo`)
// ============================================================================

describe("an open edit, when its cell is taken away", () => {
  it("is committed while its level is still open, so what was typed in the entry row is sent as a new row", () => {
    const typing = typeIn(loaded, entryKey(loaded), 25);
    const ended = answerCommit(run(typing, remove(customers, "acme")), SAVED).state;
    expect(isOpen(ended, orders)).toBe(false);
    expect(editIn(ended)).toBeNull();
    expect(commitOut(ended)).toEqual([{ kind: "insert", values: { total: 25 } }]);
  });

  it("is committed when an answer locks its row, and the cursor stays", () => {
    const typing = typeIn(loaded, "7", 20);
    const locked = refetch(typing, orders, [closed(order("7", 11)), order("8", 30)]);
    expect(editIn(locked)).toBeNull();
    expect(cursorIn(locked)).toEqual(cursorIn(typing));
    expect(totalToSave(locked, "7")).toBe(20);
  });

  it("is committed when a row above it collapses, and the cursor goes to that row", () => {
    const collapsed = run(typeIn(loaded, "7", 20), setDetails(acmeId, false));
    expect(editIn(collapsed)).toBeNull();
    expect(cursorIn(collapsed)).toMatchObject({ rowId: acmeId });
    expect(totalToSave(collapsed, "7")).toBe(20);
  });
});

// ============================================================================
// The writes follow the cursor (`DataSync.leaveDraft`, in `moveCursorTo`)
// ============================================================================

describe("a new row, when the cursor leaves it", () => {
  it("is sent if something was typed in it, and stays unsent if nothing was", () => {
    const typing = typeIn(loaded, entryKey(loaded), 25);
    expect(commitOut(run(typing, commitEdit(typing, "down")))).toEqual([{ kind: "insert", values: { total: 25 } }]);

    const added = send(loaded, { do: "addDraft", path: orders, values: { total: 5 } });
    const rowId = added.reply.ok ? added.reply.rowId! : undefined;
    const left = run(added.state, cursorTo(rowId!), UP);
    expect(newOrders(left)).toEqual([{ values: { total: 5 }, status: "editing" }]);
    expect(commitOut(left)).toBeUndefined();
  });

  it("is sent before the cursor moves, so that an answer can move the cursor to a row that only the answer has", () => {
    const start = refetch(loaded, orders, []);
    const typing = typeIn(start, entryKey(start), 25);
    const onTyped = run(typing, commitEdit(typing), { do: "setQuery", path: orders, query: { status: "open" } });
    const ticket = ticketOf(onTyped, (effect) => effect.kind === "fetch" && effect.path === orders)!;
    const { state } = step(onTyped, {
      kind: "result",
      ticket,
      result: { kind: "rowsFetched", nodes: [order("9", 5)], page: { number: 1, isLast: false } },
    });
    expect(cursorIn(state)).toEqual({ at: "cell", rowId: orderId("9"), colId: "total" });
    expect(commitOut(state)).toEqual([{ kind: "insert", values: { total: 25 } }]);
  });

  it("is dropped, and not sent, when its write is cancelled while the cursor is on it", () => {
    const entry = entryKey(loaded);
    const typing = typeIn(loaded, entry, 25);
    const onTyped = run(typing, commitEdit(typing));
    expect(cursorIn(onTyped)).toMatchObject({ rowId: orderId(entry) });
    const { writeId } = DataSync.pendingAt(onTyped.sync, orders).drafts[0]!;

    // The cancel takes the row from under the cursor. The cursor leaves a row that is gone by then, which sends nothing.
    const cancelled = run(onTyped, { do: "cancelWrite", path: orders, writeId: writeId! });
    expect(newOrders(cancelled)).toEqual([]);
    expect(commitOut(cancelled)).toBeUndefined();
    expect(listed(cancelled)).toEqual(["7", "8", "new"]);
  });
});

// ============================================================================
// The cursor follows the writes (steps 1 to 3 of `storeSync`)
// ============================================================================

describe("the cursor, when the new row it is on is saved", () => {
  /** The cursor is on a new order that is being saved. */
  function onNewOrderBeingSaved(state: GridState): GridState {
    const typing = typeIn(state, entryKey(state), 25);
    return run(typing, commitEdit(typing, "down"), UP);
  }

  it("is on the saved row from then on, and the host is told of one move", () => {
    const made = answerCommit(onNewOrderBeingSaved(loaded), savedAs(order("9", 25)));
    const location = { at: "cell", rowId: orderId("9"), colId: "total" };
    expect(cursorIn(made.state)).toEqual(location);
    expect(made.notices.filter(({ kind }) => kind === "cursorChanged")).toEqual([{ kind: "cursorChanged", location }]);
    expect(listed(made.state)).toEqual(["7", "8", "9", "new"]);
  });

  it("goes to the row beside it when the data source's filter leaves the saved row out", () => {
    const table = NodeTable.create([order("7", 10), order("8", 30)]);
    if (!table.ok) throw new Error(table.problem);
    const isLarge = ({ values }: RowNode) => Number(values.total) >= 10;
    const filtered = refetch(loaded, orders, NodeArrangement.arrange(table.table, { isIncluded: isLarge }));
    const saved = answerCommit(onNewOrderBeingSaved(filtered), savedAs(order("9", 1))).state;
    expect(listed(saved)).toEqual(["7", "8", "new"]);
    expect(cursorIn(saved)).toMatchObject({ rowId: orderId(entryKey(saved)) });
  });
});

// ============================================================================
// The rows follow the cursor (`rowKeyCursorStaysOn`, `removeRowsListedForCursor`)
// ============================================================================

describe("the row the cursor is on, when an answer leaves it out", () => {
  it("stays listed with the edit open, and goes when the cursor leaves it", () => {
    const typing = typeIn(loaded, "7", 20);
    const leftOut = refetch(typing, orders, [order("8", 30)]);
    expect(listed(leftOut)).toEqual(["7", "8", "new"]);
    expect(editIn(leftOut)).toBe(editIn(typing));

    const left = run(leftOut, cursorTo(orderId("8"), "total"));
    expect(listed(left)).toEqual(["8", "new"]);
    expect(isOpen(left, linesOf7)).toBe(false);
    expect(totalToSave(left, "7")).toBe(20);
  });
});

// ============================================================================
// The row expansion follows the cursor (`expandRowsHidingCursor`)
// ============================================================================

describe("a collapsed row, when an answer puts the cursor's row under it", () => {
  it("is expanded, and the cursor stays on its row with the edit open", () => {
    const tree = refetch(loaded, orders, [order("7", 10), order("8", 30), order("9", 5, { depth: 1 })]);
    const typing = typeIn(run(tree, { do: "setRowExpanded", rowId: orderId("8"), isExpanded: false }), "7", 20);
    expect(listed(typing)).toEqual(["7", "8", "new"]);

    const moved = refetch(typing, orders, [order("8", 30), order("7", 10, { depth: 1 }), order("9", 5, { depth: 1 })]);
    expect(listed(moved)).toEqual(["8", "7", "9", "new"]);
    expect(cursorIn(moved)).toEqual(cursorIn(typing));
    expect(editIn(moved)).toBe(editIn(typing));
  });
});

// ============================================================================
// The rows follow the writes (`replacePendingWritesInRows`, `putConfirmedSavesInRows`, `writeCellsIn`)
// ============================================================================

describe("the rows, when a write is made, answered or cancelled", () => {
  it("have the written value at once, and the row's own value again when the write is cancelled", () => {
    const written = run(loaded, writeTotal("7", 20));
    expect(totalOf(written, "7")).toBe(20);
    const refused = answerCommit(written, REFUSED).state;
    expect(totalOf(refused, "7")).toBe(20);
    const [{ writeId }] = select(refused, topics.failedWrites());
    expect(totalOf(run(refused, { do: "cancelWrite", path: orders, writeId }), "7")).toBe(10);
  });

  it("have what the data source saved with no fetch, and keep it when rows read before the save come after it", () => {
    const fetching = run(loaded, writeTotal("7", 20), { do: "refetchWhenShown", path: orders });
    const saved = answerCommit(fetching, { kind: "saved", value: { values: { total: 21 } } }).state;
    expect(totalOf(saved, "7")).toBe(21);
    expect(totalOf(answerFetch(saved, orders, [order("7", 10), order("8", 30)]), "7")).toBe(21);
  });

  it("list a written entry row as a new row under the same id, with another entry row below it", () => {
    const entry = entryKey(loaded);
    const typing = typeIn(loaded, entry, 25);
    const committed = run(typing, commitEdit(typing));
    expect(listed(committed)).toEqual(["7", "8", "new", "new"]);
    expect(cursorIn(committed)).toEqual(cursorIn(typing));
    expect(entryKey(committed)).not.toBe(entry);
  });
});

// ============================================================================
// The open levels follow the rows (`reconcileLevelsAfterRowsMoved`)
// ============================================================================

describe("the levels under a row", () => {
  it("end when a saved remove or an answer takes the row away, and are open again when an answer brings it back", () => {
    const removed = answerCommit(run(loaded, remove(orders, "7")), SAVED).state;
    expect(isOpen(removed, linesOf7)).toBe(false);

    const leftOut = refetch(loaded, orders, [order("8", 30)]);
    expect(isOpen(leftOut, linesOf7)).toBe(false);
    const back = refetch(leftOut, orders, [order("7", 10), order("8", 30)]);
    expect(isOpen(back, linesOf7)).toBe(true);
    expect(isFetchOut(back, linesOf7)).toBe(true);
  });
});

// ============================================================================
// The writes follow the open levels (`DataSync.close`, in `updateRowsAndSyncForLevelChanges`)
// ============================================================================

describe("a level that ends", () => {
  it("sends its new rows that were written to, and drops those that were not", () => {
    const added = run(loaded, { do: "addDraft", path: orders, values: { total: 5 } });
    const written = run(added, {
      do: "writeCells",
      path: orders,
      cells: [{ rowKey: entryKey(added), colId: "note", value: "rush" }],
    });
    expect(newOrders(written).map(({ values }) => values)).toEqual([{ total: 5 }, { note: "rush" }]);
    expect(commitOut(written)).toBeUndefined();

    const ended = refetch(written, customers, [customer("beta")]);
    expect(isOpen(ended, orders)).toBe(false);
    expect(newOrders(ended)).toEqual([{ values: { note: "rush" }, status: "saving" }]);
    expect(commitOut(ended)).toEqual([{ kind: "insert", values: { note: "rush" } }]);
  });
});

// ============================================================================
// The fetches follow what is mounted (`stalePaths` in `storeSync`, `reconcileLevelsAfterExpansion`,
// `replaceMountedRows`)
// ============================================================================

describe("a level whose rows are to be read again", () => {
  it("is fetched only once it is shown", () => {
    const hidden = run(loaded, setDetails(orderId("7"), false));
    const asked = run(hidden, { do: "refetchWhenShown", path: linesOf7 });
    expect(isFetchOut(asked, linesOf7)).toBe(false);
    expect(isFetchOut(run(asked, setDetails(orderId("7"), true)), linesOf7)).toBe(true);

    // Order 7 is still collapsed when Acme, above it, is expanded again.
    const acmeShownAgain = run(asked, setDetails(acmeId, false), setDetails(acmeId, true));
    expect(isFetchOut(acmeShownAgain, linesOf7)).toBe(false);
  });
});

describe("the levels under a row, in a grid that is told which rows are mounted", () => {
  const abilities = { writableLevelNames: [] };
  const ordersOf = (rowKey: RowKey) => LevelPath.child(customers, rowKey, "orders");
  const report = (from: number, to: number): GridCommand => ({
    do: "setMountedRows",
    path: customers,
    rows: { from, to },
  });
  /** Acme and Beta, both expanded, of which only Acme is mounted. */
  const acmeMounted = run(
    answerFetch(createGridState(structure, true, abilities, true, {}, {}, "reported"), customers, [
      customer("acme"),
      customer("beta"),
    ]),
    report(0, 1),
  );

  it("are fetched when a report brings the row, and given up when one leaves it out", () => {
    expect(isFetchOut(acmeMounted, ordersOf("acme"))).toBe(true);
    expect(isOpen(acmeMounted, ordersOf("beta"))).toBe(false);
    const betaMounted = run(acmeMounted, report(1, 2));
    expect(isFetchOut(betaMounted, ordersOf("acme"))).toBe(false);
    expect(isFetchOut(betaMounted, ordersOf("beta"))).toBe(true);
  });

  it("are fetched when the row moves to a mounted position, and those of the row that moved away still come", () => {
    const sorted = refetch(acmeMounted, customers, [customer("beta"), customer("acme")]);
    expect(isFetchOut(sorted, ordersOf("beta"))).toBe(true);
    expect(isFetchOut(sorted, ordersOf("acme"))).toBe(true);
  });

  it("end when an answer leaves out the row, also while the row is scrolled out of view", () => {
    const acmeOutOfView = run(acmeMounted, report(1, 2));
    expect(isOpen(acmeOutOfView, ordersOf("acme"))).toBe(true);
    const withoutAcme = refetch(acmeOutOfView, customers, [customer("beta")]);
    expect(isOpen(withoutAcme, ordersOf("acme"))).toBe(false);
  });
});

// ============================================================================
// The cursor follows the expansion (`relocateCursorFromCollapsedDetails`, `relocateCursorFromCollapsedRows`)
// ============================================================================

describe("the cursor, when a row above it collapses", () => {
  it("goes to that row, and to the outermost one when several collapse at once", () => {
    const onLine = run(loaded, cursorTo(lineId, "sku"));
    expect(cursorIn(run(onLine, setDetails(orderId("7"), false)))).toMatchObject({ rowId: orderId("7") });
    const allCollapsed = run(onLine, { do: "setAllDetailsExpanded", path: null, areExpanded: false });
    expect(cursorIn(allCollapsed)).toMatchObject({ rowId: acmeId });

    // Order 9 is under order 8, in the same level.
    const tree = refetch(loaded, orders, [order("7", 10), order("8", 30), order("9", 5, { depth: 1 })]);
    const onOrder9 = run(tree, cursorTo(orderId("9"), "note"));
    const rowCollapsed = run(onOrder9, { do: "setRowExpanded", rowId: orderId("8"), isExpanded: false });
    expect(cursorIn(rowCollapsed)).toEqual({ at: "cell", rowId: orderId("8"), colId: "note" });
  });
});

// ============================================================================
// The range follows the rows and the query (`clearRangeFromUnlistedRow`, `clearRangeIn`)
// ============================================================================

describe("a range of cells", () => {
  const range = run(loaded, cursorTo(orderId("7"), "total"), {
    do: "extendRange",
    rowId: orderId("8"),
    colId: "note",
  });
  const isOrder8InRange = (state: GridState) => select(state, topics.cell(orderId("8"), "note"))!.isInRange;

  it("ends when the row it began at is no longer listed, and the cursor stays", () => {
    expect(isOrder8InRange(range)).toBe(true);
    const without7 = refetch(range, orders, [order("8", 30)]);
    expect(isOrder8InRange(without7)).toBe(false);
    expect(cursorIn(without7)).toEqual(cursorIn(range));
  });

  it("ends at once when the user sorts its level", () => {
    const query = { sort: [{ colId: "total", direction: "descending" }] } as const;
    expect(isOrder8InRange(run(range, { do: "setQuery", path: orders, query }))).toBe(false);
  });
});

// ============================================================================
// The selected rows follow the rows and the writes (`deselectUnlistedRows`, `renameRowIfLoaded`)
// ============================================================================

describe("a selected row", () => {
  const selectRow = (rowId: RowId): GridCommand => ({ do: "setRowsSelected", rowIds: [rowId], areSelected: true });
  const selectedIn = (state: GridState) => select(state, topics.selectedRows());

  it("is deselected when an answer leaves it out", () => {
    const selected = run(loaded, selectRow(orderId("7")), selectRow(orderId("8")));
    expect(selectedIn(refetch(selected, orders, [order("8", 30)]))).toEqual([orderId("8")]);
  });

  it("stays selected when it is a new row that is saved under another id, and no save selects a row", () => {
    const newRowId = orderId(entryKey(loaded));
    const typing = typeIn(loaded, entryKey(loaded), 25);
    const typed = run(typing, commitEdit(typing));
    const savedNext = (state: GridState) =>
      answerCommit(run(state, cursorTo(orderId("7"), "total")), savedAs(order("9", 25))).state;

    expect(selectedIn(savedNext(run(typed, selectRow(newRowId))))).toEqual([orderId("9")]);
    expect(selectedIn(savedNext(typed))).toEqual([]);
  });
});
