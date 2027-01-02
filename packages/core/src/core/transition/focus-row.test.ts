// A host sends the cursor to a row by its id alone: the row may be loaded, hidden under collapsed rows, in a level that
// was never opened, or not there at all.

import { describe, expect, it } from "vitest";
import { brokenLaws } from "../../../testing/laws";
import { Cursor } from "../cursor";
import type { EffectResult } from "../effects";
import type { GridStructure } from "../open-levels";
import { createInteraction, Expansion, LevelPath, RowId, type PageAnswer, type RowKey, type RowNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "./index";

// Orders, which can stand under one another, with lines.
const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: {
      columns: [{ id: "number", edit: { startsOn: ["enter", "type"] } }, { id: "status" }],
      childLevels: ["lines"],
    },
    lines: { columns: [{ id: "sku" }, { id: "price" }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const orderId = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);
const linesOf = (rowKey: RowKey) => LevelPath.child(orders, rowKey, "lines");
const lineId = (orderKey: RowKey, rowKey: RowKey) => RowId.createForEntity(linesOf(orderKey), rowKey);
const order = (rowKey: RowKey, depth = 0, part: Partial<RowNode> = {}): RowNode => ({
  rowKey,
  levelName: "orders",
  depth,
  values: { number: rowKey, status: "" },
  ...part,
});
const line = (rowKey: RowKey): RowNode => ({ rowKey, levelName: "lines", values: { sku: rowKey } });
/** Order 3 stands under 2, and 2 under 1. */
const ORDERS = [order("1"), order("2", 1), order("3", 2), order("7")];

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput): GridTransition {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
const send = (state: GridState, command: GridCommand) => step(state, { kind: "command", command });
const focusRow = (state: GridState, rowId: RowId) => send(state, { do: "focusRow", rowId });

/** The answer to the fetch of `path` that is out. */
function answer(state: GridState, path: LevelPath, result: EffectResult): GridTransition {
  const tickets: string[] = [];
  state.effects.forEach((effect, ticket) => {
    if (effect.kind === "fetch" && effect.path === path) tickets.push(ticket);
  });
  expect(tickets).toHaveLength(1);
  return step(state, { kind: "result", ticket: tickets[0], result });
}
const answerRows = (state: GridState, path: LevelPath, nodes: readonly RowNode[], page?: PageAnswer) =>
  answer(state, path, { kind: "rowsFetched", nodes, page });
const answerError = (state: GridState, path: LevelPath) =>
  answer(state, path, { kind: "rowsFetchFailed", error: new Error("the server is down") });

/** The levels of lines that have a fetch out, in the order of their paths. */
function linesOut({ effects }: GridState): readonly LevelPath[] {
  const paths: LevelPath[] = [];
  effects.forEach((effect) => {
    if (effect.kind === "fetch" && effect.path !== orders) paths.push(effect.path);
  });
  return paths.sort();
}

/** How the focusRow ended in this transition, or "waiting" when none did. */
const outcomeOf = ({ notices }: GridTransition) =>
  notices.flatMap((notice) => (notice.kind === "promiseEnded" ? [notice.outcome] : [])).at(0) ?? "waiting";
const cursorIn = ({ state }: GridTransition) => Cursor.locationOf(state.cursor);

const created = (areRowsExpanded: boolean) =>
  createGridState(structure, false, { writableLevelNames: ["orders"] }, areRowsExpanded);
const collapsed = answerRows(created(false), orders, ORDERS).state;

describe("focusRow", () => {
  it("expands every row above a loaded row, puts the cursor on it, and asks for focus and a scroll to it", () => {
    const made = focusRow(collapsed, orderId("3"));
    expect(outcomeOf(made)).toBe("found");
    expect(cursorIn(made)).toEqual({ at: "cell", rowId: orderId("3"), colId: "number" });
    const requests = made.notices.flatMap((notice) => (notice.kind === "dom" ? [notice.request.kind] : []));
    expect(requests).toEqual(["focusCursor", "reveal"]);
  });

  it("waits for the first rows when a page calls it at once, and then goes to the row", () => {
    const asked = focusRow(created(false), orderId("3"));
    expect(outcomeOf(asked)).toBe("waiting");
    const made = answerRows(asked.state, orders, ORDERS);
    expect(outcomeOf(made)).toBe("found");
    expect(cursorIn(made)).toMatchObject({ rowId: orderId("3") });
  });

  it("expands the order of a line, whose lines were never read, and goes on when they come", () => {
    const asked = focusRow(created(false), lineId("3", "a"));
    const withOrders = answerRows(asked.state, orders, ORDERS);
    expect(outcomeOf(withOrders)).toBe("waiting");
    const made = answerRows(withOrders.state, linesOf("3"), [line("a")]);
    expect(outcomeOf(made)).toBe("found");
    expect(cursorIn(made)).toEqual({ at: "cell", rowId: lineId("3", "a"), colId: "sku" });
  });

  it("puts the cursor in the column that the host names, also in a level that was never opened", () => {
    const asked = send(collapsed, { do: "focusRow", rowId: lineId("7", "a"), colId: "price" });
    const made = answerRows(asked.state, linesOf("7"), [line("a")]);
    expect(outcomeOf(made)).toBe("found");
    expect(cursorIn(made)).toEqual({ at: "cell", rowId: lineId("7", "a"), colId: "price" });
  });

  it("goes to the named column of a cell grid whose cursor is on a whole row, and to the whole row in a list of rows", () => {
    const onRow = send(collapsed, { do: "moveCursor", to: { rowId: orderId("1") } }).state;
    const toStatus = { do: "focusRow", rowId: orderId("7"), colId: "status" } as const;
    expect(cursorIn(send(onRow, toStatus))).toEqual({ at: "cell", rowId: orderId("7"), colId: "status" });

    const rowList = createGridState(
      structure,
      false,
      { writableLevelNames: [] },
      true,
      {},
      {},
      "all",
      createInteraction({ interactionMode: "row" }),
    );
    const loaded = answerRows(rowList, orders, ORDERS).state;
    expect(cursorIn(send(loaded, toStatus))).toEqual({ at: "row", rowId: orderId("7") });
  });

  it("fetches the lines of every row that it lists by expanding the rows above, once for each", () => {
    const start = createGridState(structure, true, { writableLevelNames: ["orders"] }, false);
    const loaded = answerRows(start, orders, ORDERS).state;
    expect(linesOut(loaded)).toEqual([linesOf("1"), linesOf("7")]);
    const made = focusRow(loaded, orderId("3"));
    expect(linesOut(made.state)).toEqual(["1", "2", "3", "7"].map(linesOf));
  });

  it("does not wait for a refetch of rows that are there already", () => {
    const refetching = send(collapsed, { do: "refetchWhenShown", path: orders }).state;
    expect(outcomeOf(focusRow(refetching, orderId("3")))).toBe("found");
  });

  it("says that a row is not there when its level is loaded whole, or when its order has no lines", () => {
    expect(outcomeOf(focusRow(collapsed, orderId("99")))).toBe("notThere");
    const without = answerRows(created(true), orders, [order("7", 0, { canExpandDetails: false })]).state;
    expect(outcomeOf(focusRow(without, lineId("7", "a")))).toBe("notThere");
  });

  it("says that it cannot find a row that is not on the page, and leaves the cursor", () => {
    const paged = answerRows(created(true), orders, ORDERS, { number: 1, isLast: false }).state;
    const made = focusRow(send(paged, { do: "moveCursor", to: { rowId: orderId("1") } }).state, orderId("99"));
    expect(outcomeOf(made)).toBe("cannotFind");
    expect(cursorIn(made)).toEqual({ at: "row", rowId: orderId("1") });
  });

  it("fails when the rows that it waits for cannot be had", () => {
    expect(outcomeOf(answerError(focusRow(created(true), orderId("1")).state, orders))).toBe("failed");
  });

  it("is refused for a level or a column that the schema does not have, and while an editor holds text that cannot be read", () => {
    const nowhere = RowId.createForEntity(LevelPath.child(orders, "1", "notes"), "a");
    expect(focusRow(collapsed, nowhere).reply).toEqual({ ok: false, refusal: { why: "noSuchLevel" } });
    const noColumn = send(collapsed, { do: "focusRow", rowId: lineId("7", "a"), colId: "status" });
    expect(noColumn.reply).toEqual({ ok: false, refusal: { why: "noSuchColumn" } });
    const editing = send(collapsed, {
      do: "openEdit",
      at: { rowId: orderId("1"), colId: "number" },
      start: { kind: "enter" },
    }).state;
    const { editId } = Cursor.editOf(editing.cursor)!.opened;
    const unparsed = send(editing, { do: "reportEditValue", editId, report: { kind: "unparsed" } }).state;
    expect(focusRow(unparsed, orderId("7")).reply).toEqual({ ok: false, refusal: { why: "editUnparsed" } });
  });
});

describe("a focusRow that waits for the lines of order 7", () => {
  const waiting = focusRow(collapsed, lineId("7", "a")).state;
  const moved = { do: "moveCursor", to: { rowId: orderId("1"), colId: "status" } } as const;

  it.each<[string, GridCommand]>([
    ["the user moves the cursor", moved],
    ["the user collapses the order", { do: "setDetailsExpanded", rowId: orderId("7"), isExpanded: false }],
    ["another focusRow begins", { do: "focusRow", rowId: orderId("3") }],
    ["the lines get another query", { do: "setQuery", path: linesOf("7"), query: { sort: [], note: "other" } }],
    ["the host cancels it", { do: "cancelFocusRow" }],
  ])("is cancelled when %s, and the lines that come later move nothing", (_, command) => {
    const ended = send(waiting, command);
    expect(outcomeOf(ended)).toBe("cancelled");
    const later = answerRows(ended.state, linesOf("7"), [line("a")]);
    expect(cursorIn(later)).toEqual(cursorIn(ended));
  });

  it("still goes to the line after other things happened in the grid meanwhile", () => {
    const expanded = send(waiting, { do: "setRowExpanded", rowId: orderId("1"), isExpanded: true }).state;
    const refetched = answerRows(send(expanded, { do: "refetchWhenShown", path: orders }).state, orders, ORDERS);
    expect(outcomeOf(refetched)).toBe("waiting");
    const made = answerRows(refetched.state, linesOf("7"), [line("a")]);
    expect(outcomeOf(made)).toBe("found");
    expect(cursorIn(made)).toMatchObject({ rowId: lineId("7", "a") });
  });

  it("is cancelled when an answer leaves the order out, and ends with the grid", () => {
    const reading = send(waiting, { do: "refetchWhenShown", path: orders }).state;
    expect(outcomeOf(answerRows(reading, orders, [order("1")]))).toBe("cancelled");
    expect(outcomeOf(send(waiting, { do: "dispose" }))).toBe("disposed");
  });

  it("leaves the rows that were collapsed above it as it opened them", () => {
    const { detailsExpansion } = send(waiting, { do: "cancelFocusRow" }).state;
    expect(Expansion.isExpanded(detailsExpansion, orderId("7"))).toBe(true);
  });
});
