// What `setQuery` and `setPage` do, and what the answer to each does to the rows, the cursor and the new rows.

import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import type { EffectResult, GridEffect, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure } from "../open-levels";
import { LevelPath, RowId, type CommitResult, type PageAnswer, type Query, type RowKey, type RowNode } from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "./index";

// Orders with lines. Both are written, and orders take new rows.
const edit = { startsOn: ["enter", "type", "doubleClick", "tab"] } as const;
const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: {
      columns: [
        { id: "total", edit },
        { id: "note", edit },
      ],
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
    },
    lines: { columns: [{ id: "sku", edit }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const linesOf7 = LevelPath.child(orders, "7", "lines");
const order = (rowKey: RowKey, total: number): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total, note: "" },
});
const lineA: RowNode = { rowKey: "a", levelName: "lines", values: { sku: "a" } };
const orderId = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);
const lineId = RowId.createForEntity(linesOf7, "a");

const BY_TOTAL: Query = { sort: [{ colId: "total", direction: "ascending" }] };
const setQuery = (query: Query): GridCommand => ({ do: "setQuery", path: orders, query });
const setPage = (number: number): GridCommand => ({ do: "setPage", path: orders, page: { number } });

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

function effectOut<Kind extends "fetch" | "commit">(state: GridState, kind: Kind, path: LevelPath = orders) {
  const found: { readonly ticket: Ticket; readonly effect: Extract<GridEffect, { kind: Kind }> }[] = [];
  state.effects.forEach((effect, ticket) => {
    if (effect.kind === kind && effect.path === path)
      found.push({ ticket, effect: effect as Extract<GridEffect, { kind: Kind }> });
  });
  return found.at(0);
}
const answer = (state: GridState, kind: "fetch" | "commit", result: EffectResult, path: LevelPath = orders) =>
  step(state, { kind: "result", ticket: effectOut(state, kind, path)!.ticket, result });
/** The answer to the fetch of the orders that is out: `nodes`, which are all of them unless `page` says which page they are. */
const answerOrders = (state: GridState, nodes: readonly RowNode[], page?: PageAnswer) =>
  answer(state, "fetch", page ? { kind: "rowsFetched", nodes, page } : { kind: "rowsFetched", nodes });
const answerCommit = (state: GridState, result: CommitResult, path: LevelPath = orders) =>
  answer(state, "commit", { kind: "commitAnswered", results: [result] }, path);
const REFUSED: CommitResult = { kind: "refused", reason: "too low" };

const rowsAt = (state: GridState) => state.rowsByLevel.get(orders)!;
const listed = (state: GridState) =>
  ListedRows.between(rowsAt(state), 0, ListedRows.count(rowsAt(state))).map(({ id, kind }) =>
    kind === "draft" ? "new" : RowId.rowKey(id),
  );
const view = (state: GridState) => select(state, topics.level(orders))!;
const cursorIn = (state: GridState) => Cursor.locationOf(state.cursor);
const onCell = (rowId: RowId, colId = "total") => ({ at: "cell", rowId, colId });
const putCursor = (rowId: RowId, colId = "total"): GridCommand => ({ do: "moveCursor", to: { rowId, colId } });
const pageAsked = (state: GridState) => effectOut(state, "fetch")!.effect.page.number;
const entryId = (state: GridState) => orderId(ListedRows.entryRowKey(rowsAt(state))!);
const editIn = (state: GridState) => Cursor.editOf(state.cursor);

/** An editor open on `colId` of `rowId`, holding `value`. */
function typeIn(state: GridState, rowId: RowId, value: unknown, colId = "total"): GridState {
  const opened = run(state, { do: "openEdit", at: { rowId, colId }, start: { kind: "enter" } });
  return run(opened, {
    do: "reportEditValue",
    editId: editIn(opened)!.opened.editId,
    report: { kind: "value", value },
  });
}

const start = createGridState(structure, false, { writableLevelNames: ["orders", "lines"] });
/** Every order, 7, 8 and 9, in one answer without a page. */
const unpaged = answerOrders(start, [order("7", 30), order("8", 10), order("9", 20)]).state;
/** Page 1, 2 or 3 of a list of three pages: orders 7 and 8, orders 9 and 10, and order 11. */
const PAGES: readonly (readonly RowNode[])[] = [
  [order("7", 30), order("8", 10)],
  [order("9", 20), order("10", 50)],
  [order("11", 40)],
];
const answerPage = (state: GridState, number: number) =>
  answerOrders(state, PAGES[number - 1]!, { number, isLast: number === 3, pageCount: 3 });
const page1 = answerPage(start, 1).state;
const page2 = answerPage(run(page1, setPage(2)), 2).state;
const page3 = answerPage(run(page1, setPage(3)), 3).state;
/** `state`, in which order 7 is listed, with its line, whose new sku the data source refused. */
function failLineSave(state: GridState): GridState {
  const expanded = run(state, { do: "setDetailsExpanded", rowId: orderId("7"), isExpanded: true });
  const linesLoaded = answer(expanded, "fetch", { kind: "rowsFetched", nodes: [lineA] }, linesOf7).state;
  const written = run(linesLoaded, {
    do: "writeCells",
    path: linesOf7,
    cells: [{ rowKey: "a", colId: "sku", value: "b" }],
  });
  return answerCommit(written, REFUSED, linesOf7).state;
}

describe("a query change while an edit is open", () => {
  it("saves what was typed, keeps the rows until the sorted ones come, and then moves the cursor to the first of them", () => {
    const typed = typeIn(unpaged, orderId("7"), 99);

    const asked = send(typed, setQuery(BY_TOTAL));
    expect(editIn(asked.state)).toBeNull();
    expect(effectOut(asked.state, "commit")!.effect.operations).toMatchObject([{ rowKey: "7", value: 99 }]);
    expect(effectOut(asked.state, "fetch")!.effect).toMatchObject({ query: BY_TOTAL, page: { number: 1 } });
    expect(asked.reply).toEqual({ ok: true, promiseId: typed.nextPromiseId });
    expect(listed(asked.state)).toEqual(["7", "8", "9", "new"]);
    expect(cursorIn(asked.state)).toEqual(onCell(orderId("7")));
    expect(view(asked.state)).toMatchObject({ status: "refreshing", query: BY_TOTAL });

    const sorted = answerOrders(asked.state, [order("8", 10), order("9", 20)]);
    expect(listed(sorted.state)).toEqual(["8", "9", "new"]);
    expect(cursorIn(sorted.state)).toEqual(onCell(orderId("8")));
    expect(sorted.notices).toContainEqual({ kind: "promiseEnded", promiseId: typed.nextPromiseId, outcome: "ready" });
    expect(view(sorted.state)).toMatchObject({ status: "ready", query: BY_TOTAL, page: null });

    const saved = answerCommit(sorted.state, { kind: "saved" });
    expect(saved.notices).toMatchObject([{ kind: "writeSaved" }]);
  });
});

describe("a page turn", () => {
  it("fetches the page, replaces the rows, moves the cursor, and ends the levels under the rows that went but not their failed saves", () => {
    const failed = run(failLineSave(page1), putCursor(orderId("8"), "note"));

    const asked = send(failed, setPage(2));
    expect(effectOut(asked.state, "fetch")!.effect).toMatchObject({ query: {}, page: { number: 2 } });
    expect(listed(asked.state)).toEqual(["7", "8"]);
    expect(view(asked.state).page).toEqual({ number: 1, isLast: false, pageCount: 3 });

    const turned = answerPage(asked.state, 2).state;
    expect(listed(turned)).toEqual(["9", "10"]);
    expect(cursorIn(turned)).toEqual(onCell(orderId("9"), "note"));
    expect(view(turned).page).toEqual({ number: 2, isLast: false, pageCount: 3 });
    expect(OpenLevels.isOpen(turned.openLevels, linesOf7)).toBe(false);
    expect(DataSync.failedWrites(turned.sync)).toMatchObject([{ path: linesOf7, operation: { rowKey: "a" } }]);

    const back = answerPage(run(turned, setPage(1)), 1).state;
    expect(cursorIn(back)).toEqual(onCell(orderId("8"), "note"));
  });

  it("does nothing for the query or the page that the level has already", () => {
    const sorted = run(page1, setQuery(BY_TOTAL));
    // Another object with the same content, as when a host reads the query back from the URL.
    const sameQuery = send(sorted, setQuery({ sort: [{ colId: "total", direction: "ascending" }] }));
    expect(sameQuery.state).toBe(sorted);
    expect(sameQuery.reply).toEqual({ ok: true, settled: "unchanged" });
    const samePage = send(sorted, setPage(1));
    expect(samePage.state).toBe(sorted);
    expect(samePage.reply).toEqual({ ok: true, settled: "unchanged" });
  });
});

describe("whether the rows are of the old query or page", () => {
  it("is said from a new query or page until its answer, and not while the same list is read again", () => {
    expect(view(start).areRowsOfOldQueryOrPage).toBe(false);
    const readAgain = run(page1, { do: "refetchWhenShown", path: orders });
    expect(view(readAgain)).toMatchObject({ status: "refreshing", areRowsOfOldQueryOrPage: false });

    for (const command of [setQuery(BY_TOTAL), setPage(2)]) {
      const asked = run(page1, command);
      expect(view(asked)).toMatchObject({ status: "refreshing", areRowsOfOldQueryOrPage: true });
      expect(view(answerPage(asked, pageAsked(asked)).state)).toMatchObject({
        status: "ready",
        areRowsOfOldQueryOrPage: false,
      });
    }
    // A list without pages has no other page.
    expect(view(run(unpaged, setPage(2))).areRowsOfOldQueryOrPage).toBe(false);
  });
});

describe("setQuery and setPage", () => {
  it("ask for page 1 with a new query, and for the page with the query the level has", () => {
    const sorted = run(page3, setQuery(BY_TOTAL));
    expect(effectOut(sorted, "fetch")!.effect).toMatchObject({ query: BY_TOTAL, page: { number: 1 } });
    // The page turned to before the answer came is the one that is fetched, and the first fetch is dropped.
    const turned = run(sorted, setPage(2));
    expect(effectOut(turned, "fetch")!.effect).toMatchObject({ query: BY_TOTAL, page: { number: 2 } });
    expect(turned.effects.has(effectOut(sorted, "fetch")!.ticket)).toBe(false);
  });

  it("start from the query and the page that the grid was made with", () => {
    const made = createGridState(
      structure,
      false,
      { writableLevelNames: [] },
      true,
      { orders: BY_TOTAL },
      { orders: { number: 3 } },
    );
    expect(effectOut(made, "fetch")!.effect).toMatchObject({ query: BY_TOTAL, page: { number: 3 } });
  });

  it.each([setQuery(BY_TOTAL), setPage(2)])("are not refused for a failed save in a list below: %j", (command) => {
    const failed = failLineSave(page1);
    const asked = run(failed, command);
    const answered = answerOrders(asked, [order("9", 20)], { ...view(asked).page!, number: pageAsked(asked) }).state;
    expect(OpenLevels.isOpen(answered.openLevels, linesOf7)).toBe(false);
    expect(DataSync.failedWrites(answered.sync)).toEqual(DataSync.failedWrites(failed.sync));
  });

  it.each([setQuery(BY_TOTAL), setPage(2)])(
    "are refused while the editor of the level holds text that cannot be parsed: %j",
    (command) => {
      const opened = typeIn(page1, orderId("7"), 1);
      const unparsed = run(opened, {
        do: "reportEditValue",
        editId: editIn(opened)!.opened.editId,
        report: { kind: "unparsed" },
      });
      const { reply, state } = send(unparsed, command);
      expect(reply).toEqual({ ok: false, refusal: { why: "editUnparsed" } });
      expect(state).toBe(unparsed);
      // The query and the page that the level has replace no row, so they leave the editor alone.
      expect(send(unparsed, setPage(1)).reply).toEqual({ ok: true, settled: "unchanged" });
      expect(send(unparsed, setQuery({})).reply).toEqual({ ok: true, settled: "unchanged" });
    },
  );

  it("leave an edit in a list below open, and it is saved when the answer takes its cell away", () => {
    const expanded = run(page1, { do: "setDetailsExpanded", rowId: orderId("7"), isExpanded: true });
    const linesLoaded = answer(expanded, "fetch", { kind: "rowsFetched", nodes: [lineA] }, linesOf7).state;
    const asked = run(typeIn(linesLoaded, lineId, "b", "sku"), setPage(2));
    expect(editIn(asked)).not.toBeNull();

    const turned = answerPage(asked, 2).state;
    expect(effectOut(turned, "commit", linesOf7)!.effect.operations).toMatchObject([{ colId: "sku", value: "b" }]);
    expect(cursorIn(turned)).toMatchObject({ rowId: orderId("9") });
  });

  it("are refused for a level that is not open and for a number that no page has", () => {
    const refusalOf = (command: GridCommand) => send(page1, command).reply;
    const noSuchLevel = { ok: false, refusal: { why: "noSuchLevel" } };
    expect(refusalOf({ do: "setQuery", path: linesOf7, query: BY_TOTAL })).toEqual(noSuchLevel);
    expect(refusalOf({ do: "setPage", path: linesOf7, page: { number: 2 } })).toEqual(noSuchLevel);
    for (const number of [0, -1, 1.5, NaN])
      expect(refusalOf(setPage(number))).toEqual({ ok: false, refusal: { why: "noSuchPage" } });
  });
});

describe.each([
  { name: "a page turn", before: page2, command: setPage(3), page: { number: 3, isLast: false } },
  { name: "a filter", before: page2, command: setQuery({ status: "open" }), page: { number: 1, isLast: false } },
])("the cursor after $name", ({ before, command, page }) => {
  const onOrder9 = run(before, putCursor(orderId("9"), "note"));

  it("stays on its row when the answer has it", () => {
    const answered = answerOrders(run(onOrder9, command), [order("12", 1), order("9", 20)], page).state;
    expect(cursorIn(answered)).toEqual(onCell(orderId("9"), "note"));
  });

  it("goes to the first row, in its column, when the answer does not have its row", () => {
    const answered = answerOrders(run(onOrder9, command), [order("12", 1), order("13", 2)], page).state;
    expect(listed(answered)).toEqual(["12", "13"]);
    expect(cursorIn(answered)).toEqual(onCell(orderId("12"), "note"));
  });

  it("stays on a row in which an editor was opened since, which goes when the cursor leaves it", () => {
    const typing = typeIn(run(onOrder9, command), orderId("9"), 5);
    const answered = answerOrders(typing, [order("12", 1)], page).state;
    expect(listed(answered)).toContain("9");
    expect(editIn(answered)).toBe(editIn(typing));
    expect(listed(run(answered, putCursor(orderId("12"))))).toEqual(["12"]);
  });

  it("stays on its row when a later refresh of the same rows leaves it out, with an editor open or not", () => {
    const answered = answerOrders(run(onOrder9, command), [order("9", 20), order("12", 1)], page).state;
    for (const state of [answered, typeIn(answered, orderId("9"), 5)]) {
      const refreshed = answerOrders(
        run(state, { do: "refetchWhenShown", path: orders }),
        [order("12", 1)],
        page,
      ).state;
      expect(listed(refreshed)).toEqual(["9", "12"]);
      expect(cursorIn(refreshed)).toEqual(cursorIn(state));
      expect(listed(run(refreshed, putCursor(orderId("12"))))).toEqual(["12"]);
    }
  });

  it("goes to the first row from a list under a row that the answer does not have", () => {
    const linesOf9 = LevelPath.child(orders, "9", "lines");
    const expanded = run(before, { do: "setDetailsExpanded", rowId: orderId("9"), isExpanded: true });
    const linesLoaded = answer(expanded, "fetch", { kind: "rowsFetched", nodes: [lineA] }, linesOf9).state;
    const onLine = run(linesLoaded, putCursor(RowId.createForEntity(linesOf9, "a"), "sku"), command);
    expect(cursorIn(answerOrders(onLine, [order("9", 20)], page).state)).toEqual(cursorIn(onLine));
    expect(cursorIn(answerOrders(onLine, [order("12", 1)], page).state)).toMatchObject({ rowId: orderId("12") });
  });

  it("goes to the blank row when the answer is empty and lists one, and otherwise nowhere", () => {
    const asked = run(onOrder9, command);
    const last = answerOrders(asked, [], { ...page, isLast: true }).state;
    expect(listed(last)).toEqual(["new"]);
    expect(cursorIn(last)).toEqual(onCell(entryId(last), "note"));
    expect(cursorIn(answerOrders(asked, [], page).state)).toEqual({ at: "none" });
  });
});

describe("new rows", () => {
  const addDraft: GridCommand = { do: "addDraft", path: orders, values: { total: 5 } };
  /** The last page, on which the blank row was typed in and left, so that its save is out, with the cursor on order 11. */
  const typedAndLeft = (() => {
    const typed = typeIn(page3, entryId(page3), 60);
    return run(typed, { do: "commitEdit", editId: editIn(typed)!.opened.editId, then: "up" });
  })();
  const savedNode = order("12", 60);
  const SAVED: CommitResult = { kind: "saved", value: { node: savedNode } };

  it("are listed on the last page and on a whole list, and on no other page, and are kept meanwhile", () => {
    expect(listed(unpaged)).toEqual(["7", "8", "9", "new"]);
    expect(listed(page1)).toEqual(["7", "8"]);
    expect(listed(page3)).toEqual(["11", "new"]);

    const added = run(page3, addDraft);
    const onPage2 = answerPage(run(added, setPage(2)), 2).state;
    expect(listed(onPage2)).toEqual(["9", "10"]);
    const back = answerPage(run(onPage2, setPage(3)), 3).state;
    expect(listed(back)).toEqual(["11", "new", "new"]);
    expect(ListedRows.between(rowsAt(back), 0, 3)).toEqual(ListedRows.between(rowsAt(added), 0, 3));
  });

  it("stay listed while the cursor is on one, though the page is no longer the last, and go with the next answer after it left", () => {
    const refresh = (state: GridState) =>
      answerOrders(run(state, { do: "refetchWhenShown", path: orders }), PAGES[2]!, { number: 3, isLast: false }).state;
    const onBlankRow = run(page3, addDraft, putCursor(entryId(page3)));
    const refreshed = refresh(onBlankRow);
    expect(listed(refreshed)).toEqual(["11", "new", "new"]);
    expect(cursorIn(refreshed)).toEqual(cursorIn(onBlankRow));

    const left = run(refreshed, putCursor(orderId("11")));
    expect(listed(left)).toEqual(["11", "new", "new"]);
    expect(listed(refresh(left))).toEqual(["11"]);
  });

  it("leave the cursor on the last row of the earlier page that the user turned back to from the blank row", () => {
    const onBlankRow = run(page3, putCursor(entryId(page3)));
    const back = answerPage(run(onBlankRow, setPage(2)), 2).state;
    expect(listed(back)).toEqual(["9", "10"]);
    expect(cursorIn(back)).toEqual(onCell(orderId("10")));
  });

  describe.each([
    { answer: "page 2", command: setPage(2), pageNumber: 2, cursorAfter: "10" },
    { answer: "page 1", command: setPage(1), pageNumber: 1, cursorAfter: "8" },
    { answer: "a sorted page 1", command: setQuery(BY_TOTAL), pageNumber: 1, cursorAfter: "7" },
  ])("are sent when $answer takes the one that was typed in away", ({ command, pageNumber, cursorAfter }) => {
    const typing = typeIn(page3, entryId(page3), 60);
    const tabbed = run(typing, { do: "commitEdit", editId: editIn(typing)!.opened.editId, then: "next" });

    it.each([
      { cell: "with its editor still open", before: typing, colId: "total" },
      { cell: "in its next cell", before: tabbed, colId: "note" },
    ])("and the cursor, $cell, goes to a row of the answer", ({ before, colId }) => {
      const answered = answerPage(run(before, command), pageNumber).state;
      expect(cursorIn(answered)).toEqual(onCell(orderId(cursorAfter), colId));
      expect(effectOut(answered, "commit")!.effect.operations).toMatchObject([
        { kind: "insert", values: { total: 60 } },
      ]);
    });
  });

  it("are not put among the rows of an earlier page when they are saved before it arrives", () => {
    const asked = run(typedAndLeft, setPage(2));
    const saved = answerCommit(asked, SAVED).state;
    expect(listed(saved)).toEqual(["11", "12", "new"]);
    expect(listed(answerPage(saved, 2).state)).toEqual(["9", "10"]);
    // Had the user turned to no other page, the rows read before the save would have been given the row.
    const refreshing = answerCommit(run(typedAndLeft, { do: "refetchWhenShown", path: orders }), SAVED).state;
    expect(listed(answerPage(refreshing, 3).state)).toEqual(["11", "12", "new"]);
  });

  it("are not put among the rows of an earlier page when they are saved after it arrived", () => {
    const onPage2 = answerPage(run(typedAndLeft, setPage(2)), 2).state;
    const saved = answerCommit(onPage2, SAVED);
    expect(saved.notices).toMatchObject([{ kind: "writeSaved" }]);
    expect(listed(saved.state)).toEqual(["9", "10"]);
    const last = answerOrders(run(saved.state, setPage(3)), [order("11", 40), savedNode], { number: 3, isLast: true });
    expect(listed(last.state)).toEqual(["11", "12", "new"]);
  });

  it("are added on the last page, and refused as not writable on another", () => {
    expect(send(page2, addDraft).reply).toEqual({ ok: false, refusal: { why: "notWritable" } });
    expect(send(page3, addDraft).reply).toMatchObject({ ok: true });
  });

  it("are among the failed saves on every page when their save failed", () => {
    const failed = answerCommit(typedAndLeft, REFUSED).state;
    const onPage1 = answerPage(run(failed, setPage(1)), 1).state;
    expect(DataSync.failedWrites(onPage1.sync)).toMatchObject([
      { operation: { kind: "insert", values: { total: 60 } } },
    ]);
  });
});

describe("Down at the end of a page", () => {
  const down = keyCommand("ArrowDown");
  const focusNext = { kind: "dom", path: orders, request: { kind: "focusPager", button: "next" } };

  it("goes through the blank row on the last page and then around", () => {
    const onBlankRow = run(page3, putCursor(orderId("11")), down);
    expect(cursorIn(onBlankRow)).toEqual(onCell(entryId(page3)));
    expect(cursorIn(run(onBlankRow, down))).toEqual(onCell(orderId("11")));
  });

  it("leads to the pager from the blank row that is still listed when its page is no longer the last", () => {
    const onBlankRow = run(page3, putCursor(entryId(page3)));
    const refreshing = run(onBlankRow, { do: "refetchWhenShown", path: orders });
    const refreshed = answerOrders(refreshing, PAGES[2]!, { number: 3, isLast: false }).state;
    expect(send(refreshed, down).notices).toEqual([focusNext]);
  });

  it("reads the page on screen, not the one that is being fetched", () => {
    const asked = run(page1, putCursor(orderId("8")), setPage(3));
    expect(send(asked, down).notices).toEqual([focusNext]);
  });

  it("saves an edit that Enter ends on the last row, and asks for the pager's focus alone", () => {
    const typed = typeIn(page1, orderId("8"), 99);
    const ended = send(typed, { do: "commitEdit", editId: editIn(typed)!.opened.editId, then: "down" });
    expect(effectOut(ended.state, "commit")!.effect.operations).toMatchObject([{ rowKey: "8", value: 99 }]);
    expect(ended.notices).toEqual([focusNext]);
    expect(cursorIn(ended.state)).toEqual(onCell(orderId("8")));
  });
});

describe("an answer that the grid cannot use", () => {
  it.each([
    { number: 3, isLast: true },
    { number: "2", isLast: true },
    { number: 2 },
    { number: 2, isLast: true, pageCount: "3" },
    null,
  ])("fails the fetch and keeps the rows, when page 2 was asked for and its page is %j", (page) => {
    const { state } = answer(run(page1, setPage(2)), "fetch", { kind: "rowsFetched", nodes: PAGES[1], page });
    expect(listed(state)).toEqual(["7", "8"]);
    expect(view(state)).toMatchObject({ status: "refreshError", page: { number: 1 } });
    expect(view(state).error!.message).toMatch(/^orders: .*page/);
  });

  it("keeps the rows after a new query, for which the next fetch asks again", () => {
    const asked = run(page2, putCursor(orderId("9")), setQuery(BY_TOTAL));
    const failed = answer(asked, "fetch", { kind: "rowsFetchFailed", error: new Error("server is down") }).state;
    expect(listed(failed)).toEqual(["9", "10"]);
    expect(view(failed)).toMatchObject({ status: "refreshError", query: BY_TOTAL, page: { number: 2 } });

    const retried = run(failed, { do: "refetchImmediate", path: orders });
    expect(effectOut(retried, "fetch")!.effect).toMatchObject({ query: BY_TOTAL, page: { number: 1 } });
    expect(cursorIn(answerOrders(retried, [order("8", 10)]).state)).toEqual(onCell(orderId("8")));
  });
});
