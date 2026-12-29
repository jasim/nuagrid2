import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { Invalidation, select, topics } from "../../selectors";
import { Cursor, type EditReport } from "../cursor";
import { DataSync } from "../data-sync";
import type { GridEffect, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import {
  LevelPath,
  RowId,
  type CellEditGesture,
  type ColId,
  type CommitResult,
  type LevelRow,
  type RowNode,
} from "../shared";
import { createGridState, transition, type GridCommand, type GridInput, type GridState } from "./index";

// Customers with orders. An order's total and note are edited like text, its status not at all, and paid is a
// checkbox, on which Tab opens no editor. The total of an invoiced order is locked, and so is every cell of a closed
// one. A customer's name draws the expansion control and is edited too.
const EVERY_GESTURE: readonly CellEditGesture[] = ["enter", "type", "doubleClick", "tab"];
const isNotClosed = (row: LevelRow) => row.values.status !== "closed";
const structure = {
  rootLevelName: "customers",
  levels: {
    customers: {
      columns: [{ id: "name", hasExpansionControl: true, edit: { startsOn: EVERY_GESTURE } }, { id: "city" }],
      childLevels: ["orders"],
    },
    orders: {
      columns: [
        {
          id: "total",
          edit: { startsOn: EVERY_GESTURE, canEdit: (row: LevelRow) => isNotClosed(row) && !row.values.isInvoiced },
        },
        { id: "status" },
        { id: "paid", edit: { startsOn: ["enter", "type", "doubleClick"] as const, canEdit: isNotClosed } },
        { id: "note", edit: { startsOn: EVERY_GESTURE, canEdit: isNotClosed } },
      ],
      childLevels: [],
    },
  },
};
const customers = LevelPath.root("customers");
const orders = LevelPath.child(customers, "acme", "orders");
const acmeId = RowId.createForEntity(customers, "acme");
const orderId = (rowKey: string) => RowId.createForEntity(orders, rowKey);
const totalRowId = RowId.create(orders, "summary", "sum");
const customer = (rowKey: string): RowNode => ({
  rowKey,
  levelName: "customers",
  values: { name: rowKey, city: "Kochi" },
});
const order = (rowKey: string, total: number, kind?: "summary" | "computed-record"): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total, status: "open", paid: false, note: "" },
  ...(kind && { kind }),
});
const invoiced = (node: RowNode): RowNode => ({ ...node, values: { ...node.values, isInvoiced: true } });
const closed = (node: RowNode): RowNode => ({ ...node, values: { ...node.values, status: "closed" } });
const ORDERS = [order("7", 10), order("8", 30), order("sum", 40, "summary")];

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput) {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });
/** The state after `command`, which must not be refused. */
function run(state: GridState, command: GridCommand): GridState {
  const made = send(state, command);
  expect(made.reply).toMatchObject({ ok: true });
  return made.state;
}
const answerFetch = (state: GridState, path: LevelPath, nodes: readonly RowNode[]): GridState => {
  const [ticket] = ticketsOf(state, (effect) => effect.kind === "fetch" && effect.path === path);
  return step(state, { kind: "result", ticket: ticket!, result: { kind: "rowsFetched", nodes } }).state;
};
const refetch = (state: GridState, path: LevelPath, nodes: readonly RowNode[]) =>
  answerFetch(run(state, { do: "refetchWhenShown", path }), path, nodes);
function answerCommit(state: GridState, result: CommitResult): GridState {
  const [ticket] = ticketsOf(state, ({ kind }) => kind === "commit");
  const results = [result];
  return step(state, { kind: "result", ticket: ticket!, result: { kind: "commitAnswered", results } }).state;
}
const refuseCommit = (state: GridState) => answerCommit(state, { kind: "refused", reason: "too low" });
/** Acme is removed, and with it the level of its orders. */
const removeAcme = (state: GridState) =>
  answerCommit(run(state, { do: "removeRows", path: customers, rowKeys: ["acme"] }), { kind: "saved" });
function ticketsOf(state: GridState, isWanted: (effect: GridEffect) => boolean): readonly Ticket[] {
  const tickets: Ticket[] = [];
  state.effects.forEach((effect, ticket) => void (isWanted(effect) && tickets.push(ticket)));
  return tickets;
}

const editIn = (state: GridState) => Cursor.editOf(state.cursor);
const cursorIn = (state: GridState) => Cursor.locationOf(state.cursor);
const cellAt = (state: GridState, rowKey: string, colId: ColId) => select(state, topics.cell(orderId(rowKey), colId))!;
/** The value that waits to be saved in a cell of an order, though its level may have closed. */
const writeTo = (state: GridState, rowKey: string, colId: ColId) =>
  DataSync.pendingAt(state.sync, orders).cells.get(rowKey)?.get(colId)?.value;
const hasNoWrites = (state: GridState) => DataSync.pendingAt(state.sync, orders).cells.size === 0;

const moveCursorToCell = (state: GridState, rowKey: string, colId: ColId) =>
  run(state, { do: "moveCursor", to: { rowId: orderId(rowKey), colId } });
/** An edit is open on the cell, and its editor has reported `report`. */
function editing(state: GridState, rowKey: string, colId: ColId, report?: EditReport): GridState {
  const opened = run(state, { do: "openEdit", at: { rowId: orderId(rowKey), colId }, start: { kind: "enter" } });
  return report ? run(opened, { do: "reportEditValue", editId: editIn(opened)!.opened.editId, report }) : opened;
}
const typed = (value: unknown): EditReport => ({ kind: "value", value });

const rootLoaded = answerFetch(
  createGridState(structure, false, { writableLevelNames: ["customers", "orders"] }),
  customers,
  [customer("acme"), customer("beta")],
);
const expandAcme = { do: "setDetailsExpanded", rowId: acmeId, isExpanded: true } as const;
const loaded = answerFetch(run(rootLoaded, expandAcme), orders, ORDERS);

describe("opening an editor", () => {
  it("is done by Enter, by a typed character, by a double press and by a command, each saying what opened it", () => {
    const onTotal = moveCursorToCell(loaded, "7", "total");
    const press = { do: "press", rowId: orderId("7"), colId: "total" } as const;
    const ways = [
      [keyCommand("Enter"), { kind: "enter" }],
      [keyCommand("5"), { kind: "type", typedSeed: "5" }],
      [keyCommand("A", { hasShift: true }), { kind: "type", typedSeed: "A" }],
      [keyCommand(" "), { kind: "type", typedSeed: " " }],
      [{ ...press, isDouble: true }, { kind: "doubleClick" }],
      [{ do: "openEdit", start: { kind: "enter" } }, { kind: "enter" }],
    ] as const;
    for (const [command, start] of ways) {
      expect(editIn(run(onTotal, command))).toEqual({
        opened: { editId: 1, start },
        startValue: 10,
        reported: { kind: "nothing" },
      });
    }
    expect(editIn(run(onTotal, { ...press, isDouble: false }))).toBeNull();
  });

  it("moves the cursor to the cell the command names, and gives each edit an id of its own", () => {
    const first = editing(loaded, "7", "total");
    const second = editing(first, "8", "note");
    expect(cursorIn(second)).toEqual({ at: "cell", rowId: orderId("8"), colId: "note" });
    expect([editIn(first)!.opened.editId, editIn(second)!.opened.editId]).toEqual([1, 2]);
  });

  it("is refused where the user cannot edit, which moves nothing", () => {
    const readOnly = { ...loaded, writableLevelNames: ["customers"] };
    const total = { rowId: orderId("7"), colId: "total" };
    for (const [state, at] of [
      [loaded, { ...total, colId: "status" }],
      [loaded, { ...total, rowId: totalRowId }],
      [readOnly, total],
      [loaded, undefined], // The cursor is on no cell.
    ] as const) {
      const made = transition(state, { kind: "command", command: { do: "openEdit", at, start: { kind: "enter" } } });
      expect(made.reply).toEqual({ ok: false, refusal: { why: "notEditable" } });
      expect(made.state).toBe(state);
    }
  });

  it("leaves a key to the page that its cell does nothing with", () => {
    const onStatus = moveCursorToCell(loaded, "7", "status");
    for (const [state, command] of [
      [onStatus, keyCommand("5")],
      [onStatus, keyCommand("Enter")],
      [moveCursorToCell(loaded, "7", "total"), keyCommand("5", { hasControl: true })],
      [moveCursorToCell(loaded, "7", "total"), keyCommand("5", { pressedOn: "grid" })],
      [moveCursorToCell(loaded, "7", "total"), keyCommand("F2")],
      [run(loaded, { do: "moveCursor", to: { rowId: orderId("7") } }), keyCommand("5")],
    ] as const) {
      const made = send(state, command);
      expect(made.reply).toMatchObject({ isConsumed: false });
      expect(editIn(made.state)).toBeNull();
    }
  });

  it("wins over expanding for Enter, and expanding wins for Space", () => {
    const onName = run(loaded, { do: "moveCursor", to: { rowId: acmeId, colId: "name" } });
    expect(editIn(run(onName, keyCommand("Enter")))).toMatchObject({
      opened: { start: { kind: "enter" } },
      startValue: "acme",
    });
    const collapsed = run(onName, keyCommand(" "));
    expect(editIn(collapsed)).toBeNull();
    expect(select(collapsed, topics.row(acmeId))!.isDetailsExpanded).toBe(false);
  });
});

describe("a cell that its column locks on some rows", () => {
  const withInvoiced = refetch(loaded, orders, [invoiced(ORDERS[0]), ...ORDERS.slice(1)]);

  it("opens no editor by Enter, by a typed character, by a double press or by a command, and the cell beside it does", () => {
    const waysOn = (colId: ColId): readonly GridCommand[] => [
      keyCommand("Enter"),
      keyCommand("5"),
      { do: "press", rowId: orderId("7"), colId, isDouble: true },
    ];
    const onTotal = moveCursorToCell(withInvoiced, "7", "total");
    for (const command of waysOn("total")) expect(editIn(run(onTotal, command))).toBeNull();
    const onNote = moveCursorToCell(withInvoiced, "7", "note");
    for (const command of waysOn("note")) expect(editIn(run(onNote, command))).not.toBeNull();

    const at = { rowId: orderId("7"), colId: "total" };
    expect(send(withInvoiced, { do: "openEdit", at, start: { kind: "enter" } }).reply).toEqual({
      ok: false,
      refusal: { why: "notEditable" },
    });
  });

  it("says in its view that it cannot be edited, and the same column on another row that it can", () => {
    expect(cellAt(withInvoiced, "7", "total").isEditable).toBe(false);
    expect(cellAt(withInvoiced, "7", "note").isEditable).toBe(true);
    expect(cellAt(withInvoiced, "8", "total").isEditable).toBe(true);
  });

  it("is not opened on a total's row by a condition that says yes there", () => {
    const { edit } = structure.levels.orders.columns[0];
    const sum = ListedRows.byId(loaded.rowsByLevel.get(orders)!, totalRowId)!;
    expect(edit!.canEdit!(sum)).toBe(true);
    const onSum = run(loaded, { do: "moveCursor", to: { rowId: totalRowId, colId: "total" } });
    expect(editIn(run(onSum, keyCommand("Enter")))).toBeNull();
    expect(select(loaded, topics.cell(totalRowId, "total"))!.isEditable).toBe(false);
  });

  it("is still written by a host's writeCells", () => {
    const cells = [{ rowKey: "7", colId: "total", value: 20 }];
    const written = run(withInvoiced, { do: "writeCells", path: orders, cells });
    expect(cellAt(written, "7", "total")).toMatchObject({ value: 20, isEditable: false });
    expect(writeTo(written, "7", "total")).toBe(20);
  });
});

describe("what is shown of an edit", () => {
  it("is on its own cell, says nothing of what is typed, and wakes nobody for that", () => {
    const opened = editing(loaded, "7", "total");
    const { edit } = cellAt(opened, "7", "total");
    expect(edit).toEqual({ editId: 1, start: { kind: "enter" } });
    expect(cellAt(opened, "8", "total").edit).toBeNull();
    const reported = send(opened, { do: "reportEditValue", editId: 1, report: typed(20) });
    expect(reported.invalidation).toEqual(Invalidation.NONE);
    expect(cellAt(reported.state, "7", "total")).toEqual(cellAt(opened, "7", "total"));
    expect(cellAt(reported.state, "7", "total").edit).toBe(edit);
  });

  it("is unfinished work of the grid for as long as it is open, whatever was typed", () => {
    const hasUnfinished = (state: GridState) => select(state, topics.grid()).hasUnfinishedWrites;
    const opened = editing(loaded, "7", "total");
    expect([loaded, opened, run(opened, { do: "cancelEdit", editId: 1 })].map(hasUnfinished)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("asks for focus in the editor when it opens, and on the cell when a command ends it there", () => {
    const requestsOf = (state: GridState, command: GridCommand) =>
      send(state, command).notices.flatMap((notice) => (notice.kind === "dom" ? [notice.request.kind] : []));
    const opened = editing(loaded, "7", "total", typed(20));
    const to = { rowId: orderId("8"), colId: "total" };
    expect(requestsOf(moveCursorToCell(loaded, "7", "total"), keyCommand("Enter"))).toEqual(["focusCellEditor"]);
    expect(requestsOf(opened, { do: "cancelEdit", editId: 1 })).toEqual(["focusCursor"]);
    expect(requestsOf(opened, { do: "commitEdit", editId: 1 })).toEqual(["focusCursor"]);
    // A move says itself how it treats focus.
    expect(requestsOf(opened, { do: "commitEdit", editId: 1, then: "down" })).toEqual(["focusCursor", "reveal"]);
    expect(requestsOf(opened, { do: "moveCursor", to, focus: "keep", scroll: "keep" })).toEqual([]);
    expect(requestsOf(opened, { ...expandAcme, isExpanded: false })).toEqual([]);
    expect(requestsOf(editing(loaded, "7", "note"), keyCommand("Tab", { pressedOn: "editor" }))).toEqual([
      "focusCursor",
      "reveal",
      "focusCellEditor",
    ]);
  });
});

describe("saving an edit", () => {
  const typedTotal = editing(loaded, "7", "total", typed(20));
  const editId = editIn(typedTotal)!.opened.editId;

  it("writes what was typed, as a write of the cell is, and leaves the cursor or moves it on", () => {
    const written = run(moveCursorToCell(loaded, "7", "total"), {
      do: "writeCells",
      path: orders,
      cells: [{ rowKey: "7", colId: "total", value: 20 }],
    });
    const stayed = run(typedTotal, { do: "commitEdit", editId });
    expect(editIn(stayed)).toBeNull();
    expect(cellAt(stayed, "7", "total")).toEqual(cellAt(written, "7", "total"));
    const commitsOf = (state: GridState) =>
      ticketsOf(state, ({ kind }) => kind === "commit").map((ticket) => state.effects.get(ticket));
    expect(commitsOf(stayed)).toEqual(commitsOf(written));
    expect(cursorIn(stayed)).toEqual({ at: "cell", rowId: orderId("7"), colId: "total" });
    const below = run(typedTotal, { do: "commitEdit", editId, then: "down" });
    expect(cellAt(below, "7", "total").value).toBe(20);
    expect(cursorIn(below)).toEqual({ at: "cell", rowId: orderId("8"), colId: "total" });
  });

  it("writes the value given with the command rather than the reported one", () => {
    expect(cellAt(run(typedTotal, { do: "commitEdit", editId, value: 25 }), "7", "total").value).toBe(25);
  });

  it("is what a move of the cursor elsewhere, a press elsewhere and another opening do", () => {
    const elsewhere = { rowId: orderId("8"), colId: "note" };
    for (const command of [
      { do: "moveCursor", to: elsewhere },
      { do: "moveCursor", to: { rowId: orderId("7") } },
      { do: "moveCursor", to: null },
      { do: "press", ...elsewhere, isDouble: false },
      { do: "openEdit", at: elsewhere, start: { kind: "enter" } },
      keyCommand("ArrowDown"),
      keyCommand("Tab", { pressedOn: "editor" }),
    ] as const) {
      const after = run(typedTotal, command);
      expect(cellAt(after, "7", "total").value).toBe(20);
      expect(editIn(after)?.opened.editId).not.toBe(editId);
    }
  });

  it("is not done by what names the edit's own cell, by other keys in the editor or by other commands", () => {
    const here = { rowId: orderId("7"), colId: "total" };
    for (const command of [
      { do: "moveCursor", to: here },
      { do: "press", ...here, isDouble: true },
      { do: "openEdit", at: here, start: { kind: "enter" } },
      { do: "openEdit", start: { kind: "enter" } },
      keyCommand("ArrowDown", { pressedOn: "editor" }),
      keyCommand("Enter", { pressedOn: "editor" }),
      { do: "refetchImmediate", path: orders },
    ] as const) {
      const after = run(typedTotal, command);
      expect(editIn(after)).toEqual(editIn(typedTotal));
      expect(hasNoWrites(after)).toBe(true);
    }
  });

  it("writes nothing when nothing was typed, or the value the cell showed was", () => {
    for (const report of [undefined, { kind: "nothing" }, typed(10)] as const) {
      const after = run(editing(loaded, "7", "total", report), keyCommand("ArrowDown"));
      expect(editIn(after)).toBeNull();
      expect(hasNoWrites(after)).toBe(true);
    }
  });

  it("takes the place of a write that was refused, and leaves that with its mark when nothing was typed", () => {
    const refused = refuseCommit(run(typedTotal, { do: "commitEdit", editId }));
    expect(cellAt(refused, "7", "total").writeState).toMatchObject({ status: "refused" });
    const reopened = editing(refused, "7", "total");
    expect(editIn(reopened)!.startValue).toBe(20);
    const untouched = run(reopened, { do: "commitEdit", editId: editIn(reopened)!.opened.editId });
    expect(cellAt(untouched, "7", "total")).toEqual(cellAt(refused, "7", "total"));
    const corrected = run(reopened, { do: "commitEdit", editId: editIn(reopened)!.opened.editId, value: 30 });
    expect(cellAt(corrected, "7", "total")).toMatchObject({ value: 30, writeState: { status: "saving" } });
  });
});

describe("an edit that is not saved", () => {
  it("writes nothing when it is cancelled, or the grid is disposed", () => {
    const typedTotal = editing(loaded, "7", "total", typed(20));
    const cancelled = run(typedTotal, { do: "cancelEdit", editId: editIn(typedTotal)!.opened.editId });
    expect(editIn(cancelled)).toBeNull();
    expect(cursorIn(cancelled)).toEqual(cursorIn(typedTotal));
    expect(hasNoWrites(cancelled)).toBe(true);
    const disposed = run(typedTotal, { do: "dispose" });
    expect([editIn(disposed), hasNoWrites(disposed)]).toEqual([null, true]);
  });

  it("stays open when what would save it is refused: its text cannot be parsed, or the place to go is not there", () => {
    const unparsed = editing(loaded, "7", "total", { kind: "unparsed" });
    const typedTotal = editing(loaded, "7", "total", typed(20));
    const missing = { rowId: orderId("9"), colId: "total" };
    for (const [state, command, why] of [
      [unparsed, keyCommand("Tab", { pressedOn: "editor" }), "editUnparsed"],
      [unparsed, { do: "press", rowId: orderId("8"), colId: "total", isDouble: false }, "editUnparsed"],
      [unparsed, { do: "commitEdit", editId: editIn(unparsed)!.opened.editId }, "editUnparsed"],
      [typedTotal, { do: "press", ...missing, isDouble: false }, "noSuchRow"],
      [typedTotal, { do: "openEdit", at: missing, start: { kind: "enter" } }, "noSuchRow"],
      [typedTotal, { do: "openEdit", at: { ...missing, rowId: totalRowId }, start: { kind: "enter" } }, "notEditable"],
    ] as const) {
      const made = send(state, command);
      expect(made.reply).toEqual({ ok: false, refusal: { why } });
      expect(made.state).toBe(state);
    }
    expect(editIn(run(unparsed, { do: "cancelEdit", editId: editIn(unparsed)!.opened.editId }))).toBeNull();
  });

  it("cannot be named by a command once it has ended", () => {
    const first = editing(loaded, "7", "total");
    const { editId } = editIn(first)!.opened;
    const second = editing(first, "8", "total", typed(5));
    for (const state of [second, run(second, { do: "cancelEdit", editId: editIn(second)!.opened.editId })]) {
      for (const command of [
        { do: "reportEditValue", editId, report: typed(1) },
        { do: "commitEdit", editId, value: 1 },
        { do: "cancelEdit", editId },
      ] as const) {
        const made = send(state, command);
        expect(made.reply).toEqual({ ok: false, refusal: { why: "staleEdit" } });
        expect(made.state).toBe(state);
      }
    }
  });
});

describe("Tab in an editor", () => {
  it("opens the next cell's editor, and only stops on a cell that has none or on a checkbox", () => {
    const tab = (state: GridState, hasShift = false) =>
      run(state, keyCommand("Tab", { pressedOn: "editor", hasShift }));
    const onStatus = tab(editing(loaded, "7", "total", typed(20)));
    expect(cursorIn(onStatus)).toEqual({ at: "cell", rowId: orderId("7"), colId: "status" });
    expect(editIn(onStatus)).toBeNull();

    const onNote = editing(loaded, "7", "note");
    const onPaid = tab(onNote, true);
    expect(cursorIn(onPaid)).toEqual({ at: "cell", rowId: orderId("7"), colId: "paid" });
    expect(editIn(onPaid)).toBeNull();

    const onNextTotal = tab(onNote);
    expect(cursorIn(onNextTotal)).toEqual({ at: "cell", rowId: orderId("8"), colId: "total" });
    expect(editIn(onNextTotal)).toMatchObject({ opened: { start: { kind: "tab" } }, startValue: 30 });
    expect(hasNoWrites(onNextTotal)).toBe(true);
  });
});

describe("an edit whose cell is taken away", () => {
  const typedTotal = editing(loaded, "7", "total", typed(20));

  it("is saved when the row above it collapses, and the value is there when it expands again", () => {
    const collapsed = run(typedTotal, { ...expandAcme, isExpanded: false });
    expect(editIn(collapsed)).toBeNull();
    expect(cursorIn(collapsed)).toMatchObject({ rowId: acmeId });
    expect(cellAt(run(collapsed, expandAcme), "7", "total").value).toBe(20);
  });

  it("is saved when its whole level ends, but for text that could not be parsed", () => {
    const ended = removeAcme(typedTotal);
    expect(OpenLevels.isOpen(ended.openLevels, orders)).toBe(false);
    expect(editIn(ended)).toBeNull();
    expect(writeTo(ended, "7", "total")).toBe(20);

    const unparsed = removeAcme(editing(loaded, "7", "total", { kind: "unparsed" }));
    expect([editIn(unparsed), hasNoWrites(unparsed)]).toEqual([null, true]);
  });

  it("is saved when a fetch makes its row one that is not edited, with the value in the rows just stored", () => {
    const computed = refetch(typedTotal, orders, [order("7", 11, "computed-record"), ...ORDERS.slice(1)]);
    expect(cursorIn(computed)).toEqual(cursorIn(typedTotal));
    expect(editIn(computed)).toBeNull();
    expect(cellAt(computed, "7", "total")).toMatchObject({ value: 20, writeState: { status: "saving" } });
  });

  it("is saved when a fetch brings its row with the cell locked, and stays open when another cell is", () => {
    const answer = [invoiced(order("7", 11)), ...ORDERS.slice(1)];
    const locked = refetch(typedTotal, orders, answer);
    expect(cursorIn(locked)).toEqual(cursorIn(typedTotal));
    expect(editIn(locked)).toBeNull();
    expect(cellAt(locked, "7", "total")).toMatchObject({ value: 20, writeState: { status: "saving" } });

    const typedNote = editing(loaded, "7", "note", typed("call first"));
    expect(editIn(refetch(typedNote, orders, answer))).toEqual(editIn(typedNote));
  });

  it("stays open through a fetch that brings its row with another value", () => {
    const fetched = refetch(typedTotal, orders, [order("7", 11), ...ORDERS.slice(1)]);
    expect(editIn(fetched)).toEqual(editIn(typedTotal));
    expect(cellAt(fetched, "7", "total").value).toBe(11);
  });
});

describe("the row the cursor is on, when an answer leaves it out", () => {
  const keysAt = (state: GridState, path: LevelPath) => {
    const rows = state.rowsByLevel.get(path);
    return rows && ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => RowId.rowKey(id));
  };
  const isListedForCursor = (state: GridState, rowId: RowId) => select(state, topics.row(rowId))?.isListedForCursor;
  const typing = editing(loaded, "7", "total", typed(20));
  const leftOut = refetch(typing, orders, ORDERS.slice(1));

  it("stays, so that all that is typed is saved in it, and goes when the cursor leaves it", () => {
    expect(keysAt(leftOut, orders)).toEqual(["7", "8", "sum"]);
    expect(isListedForCursor(leftOut, orderId("7"))).toBe(true);
    expect(leftOut.cursor).toBe(typing.cursor);

    const { editId } = editIn(leftOut)!.opened;
    const typedOn = run(leftOut, { do: "reportEditValue", editId, report: typed(2055) });
    // Another answer without it, while the user still types.
    const again = refetch(typedOn, orders, ORDERS.slice(1));
    expect(editIn(again)).toEqual(editIn(typedOn));

    const nextCell = run(again, { do: "commitEdit", editId, then: "right" });
    expect(cursorIn(nextCell)).toEqual({ at: "cell", rowId: orderId("7"), colId: "status" });
    expect(cellAt(nextCell, "7", "total").value).toBe(2055);
    expect(keysAt(nextCell, orders)).toEqual(["7", "8", "sum"]);

    const left = run(nextCell, keyCommand("ArrowDown"));
    expect(cursorIn(left)).toEqual({ at: "cell", rowId: orderId("8"), colId: "status" });
    expect(keysAt(left, orders)).toEqual(["8", "sum"]);
    // The save goes on without the row, and only to it.
    expect([writeTo(left, "7", "total"), writeTo(left, "8", "total")]).toEqual([2055, undefined]);
  });

  it("goes also when the cursor leaves it by a collapse, and what was typed is saved", () => {
    const collapsed = run(leftOut, { ...expandAcme, isExpanded: false });
    expect(cursorIn(collapsed)).toMatchObject({ rowId: acmeId });
    expect(writeTo(collapsed, "7", "total")).toBe(20);
    expect(keysAt(collapsed, orders)).toEqual(["8", "sum"]);
  });

  it("is a row like any other again once an answer has it", () => {
    const back = refetch(leftOut, orders, [ORDERS[1], order("7", 11), ORDERS[2]]);
    expect(isListedForCursor(back, orderId("7"))).toBe(false);
    expect(keysAt(back, orders)).toEqual(["8", "7", "sum"]);
    expect(editIn(back)).toBe(editIn(leftOut));
    expect(keysAt(run(back, { do: "moveCursor", to: { rowId: orderId("8") } }), orders)).toEqual(["8", "7", "sum"]);
  });

  it("stays with the level under it for as long as the cursor is in that level", () => {
    const withoutAcme = refetch(typing, customers, [customer("beta")]);
    expect(keysAt(withoutAcme, customers)).toEqual(["acme", "beta"]);
    expect(editIn(withoutAcme)).toBe(editIn(typing));

    const onNextOrder = moveCursorToCell(withoutAcme, "8", "note");
    expect(keysAt(onNextOrder, customers)).toEqual(["acme", "beta"]);
    const onAcme = run(onNextOrder, { do: "moveCursor", to: { rowId: acmeId } });
    expect(keysAt(onAcme, customers)).toEqual(["acme", "beta"]);

    const left = run(onNextOrder, { do: "moveCursor", to: { rowId: RowId.createForEntity(customers, "beta") } });
    expect(keysAt(left, customers)).toEqual(["beta"]);
    expect(OpenLevels.isOpen(left.openLevels, orders)).toBe(false);
  });

  it("goes with the answer when none of its cells can be edited, and the cursor to the next row", () => {
    const readOnly = refetch(loaded, orders, [order("7", 10, "computed-record"), ...ORDERS.slice(1)]);
    const refetched = refetch(moveCursorToCell(readOnly, "7", "total"), orders, ORDERS.slice(1));
    expect(keysAt(refetched, orders)).toEqual(["8", "sum"]);
    expect(cursorIn(refetched)).toEqual({ at: "cell", rowId: orderId("8"), colId: "total" });
  });

  it("goes with the answer when its columns lock every cell of it, and stays when they lock only one", () => {
    const listedAfterRefetch = (node: RowNode) => {
      const before = refetch(loaded, orders, [node, ...ORDERS.slice(1)]);
      return keysAt(refetch(moveCursorToCell(before, "7", "total"), orders, ORDERS.slice(1)), orders);
    };
    expect(listedAfterRefetch(closed(ORDERS[0]))).toEqual(["8", "sum"]);
    expect(listedAfterRefetch(invoiced(ORDERS[0]))).toEqual(["7", "8", "sum"]);
  });
});
