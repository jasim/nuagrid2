import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { isTopicCovered } from "../../../testing/covers";
import { brokenLaws } from "../../../testing/laws";
import { select, topics } from "../../selectors";
import { Cursor } from "../cursor";
import type { GridEffect, Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure } from "../open-levels";
import {
  createInteraction,
  LevelPath,
  RowId,
  type ColId,
  type CommitResult,
  type RowKey,
  type RowNode,
} from "../shared";
import {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "./index";

// Orders with lines and a blank row at the end. A subtotal stands between orders 3 and 4. A customer may not be
// cleared, a status and a note may, and the channel has no editor.
const edit = { startsOn: ["enter", "type", "doubleClick", "tab"] } as const;
const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: {
      columns: [
        { id: "customer", edit, isBackspaceCellClearDisabled: true },
        { id: "status", edit },
        { id: "note", edit },
        { id: "channel" },
      ],
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
    },
    lines: {
      columns: [
        { id: "sku", edit },
        { id: "status", edit },
      ],
      childLevels: [],
    },
  },
};
const orders = LevelPath.root("orders");
const orderId = (rowKey: RowKey) => RowId.createForEntity(orders, rowKey);
const order = (rowKey: RowKey, depth = 0): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { customer: `c${rowKey}`, status: `s${rowKey}`, note: `n${rowKey}`, channel: "web" },
  depth,
});
const subtotal: RowNode = { rowKey: "sub", levelName: "orders", values: { status: "3 orders" }, kind: "summary" };
const ORDERS = [order("1"), order("2"), order("3"), subtotal, order("4"), order("5")];

/** Runs one input and holds every law of a transition over it. */
function step(state: GridState, input: GridInput): GridTransition {
  const made = transition(state, input);
  expect(brokenLaws(state, input, made)).toEqual([]);
  return made;
}
/** The state after `commands`, none of which may be refused. */
function run(state: GridState, ...commands: readonly GridCommand[]): GridState {
  return commands.reduce((before, command) => {
    const made = step(before, { kind: "command", command });
    expect(made.reply).toMatchObject({ ok: true });
    return made.state;
  }, state);
}
function effectsOut(state: GridState, kind: GridEffect["kind"]) {
  const found: { readonly ticket: Ticket; readonly effect: GridEffect }[] = [];
  state.effects.forEach((effect, ticket) => void (effect.kind === kind && found.push({ ticket, effect })));
  return found;
}
const answerFetch = (state: GridState, nodes: readonly RowNode[], page?: { number: number; isLast: boolean }) =>
  step(state, {
    kind: "result",
    ticket: effectsOut(state, "fetch")[0].ticket,
    result: { kind: "rowsFetched", nodes, ...(page && { page }) },
  }).state;
const refetch = (state: GridState, nodes: readonly RowNode[]) =>
  answerFetch(run(state, { do: "refetchWhenShown", path: orders }), nodes);
const answerCommit = (state: GridState, ...results: readonly CommitResult[]) =>
  step(state, {
    kind: "result",
    ticket: effectsOut(state, "commit")[0].ticket,
    result: { kind: "commitAnswered", results },
  }).state;

const loaded = answerFetch(createGridState(structure, false, { writableLevelNames: ["orders", "lines"] }), ORDERS);

const shift = (key: string) => keyCommand(key, { hasShift: true });
const press = (rowKey: RowKey, colId: ColId): GridCommand => ({
  do: "press",
  rowId: orderId(rowKey),
  colId,
  isDouble: false,
});
const extendTo = (rowKey: RowKey, colId: ColId): GridCommand => ({
  do: "extendRange",
  rowId: orderId(rowKey),
  colId,
});
/** The range from the one cell to the other, with the cursor on the second. */
const rangeOf = (from: [RowKey, ColId], to: [RowKey, ColId], state = loaded) =>
  run(state, press(...from), extendTo(...to));
const cellIn = (state: GridState, rowKey: RowKey, colId: ColId) => select(state, topics.cell(orderId(rowKey), colId))!;
const statusesIn = (state: GridState, rowKeys = ["1", "2", "3", "4", "5"]) =>
  rowKeys.map((rowKey) => cellIn(state, rowKey, "status").value);
const UNCHANGED = ["s1", "s2", "s3", "s4", "s5"];
const cursorIn = (state: GridState) => {
  const location = Cursor.locationOf(state.cursor);
  return location.at === "cell" ? [RowId.rowKey(location.rowId), location.colId] : location.at;
};
const rowIdsIn = (state: GridState) => {
  const rows = state.rowsByLevel.get(orders)!;
  return ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => id);
};
/** The new row above the blank one, and the blank row. */
const newRowIdIn = (state: GridState) => rowIdsIn(state).at(-2)!;
const blankRowIdIn = (state: GridState) => rowIdsIn(state).at(-1)!;
/** The rows with highlighted cells, each with its highlighted columns. */
const highlighted = (state: GridState) =>
  rowIdsIn(state).flatMap((rowId) => {
    const colIds = structure.levels.orders.columns
      .map(({ id }) => id)
      .filter((colId) => select(state, topics.cell(rowId, colId))!.isInRange);
    return colIds.length > 0 ? [`${RowId.rowKey(rowId)}: ${colIds.join(" ")}`] : [];
  });
/** What each commit that is out writes. */
const commitsOut = (state: GridState) =>
  effectsOut(state, "commit").map(({ effect }) => (effect.kind === "commit" ? effect.operations : []));

describe("a range of cells", () => {
  it("is made with Shift+Down across a subtotal, and Delete empties its orders in one commit", () => {
    const range = run(loaded, press("2", "status"), shift("ArrowDown"), shift("ArrowDown"), shift("ArrowDown"));
    expect(highlighted(range)).toEqual(["2: status", "3: status", "sub: status", "4: status"]);
    expect(cursorIn(range)).toEqual(["4", "status"]);

    const cleared = run(range, keyCommand("Delete"));
    expect(statusesIn(cleared)).toEqual(["s1", null, null, null, "s5"]);
    const subtotalId = RowId.create(orders, "summary", "sub");
    expect(select(cleared, topics.cell(subtotalId, "status"))!.value).toBe("3 orders");
    expect(commitsOut(cleared)).toEqual([
      ["2", "3", "4"].map((rowKey) => expect.objectContaining({ kind: "set", rowKey, colId: "status", value: null })),
    ]);
    expect(highlighted(cleared)).toEqual(highlighted(range));
  });

  it("passes over a static row, which the cursor cannot be on, and stops at the last row that it can", () => {
    const blank = (rowKey: RowKey): RowNode => ({ rowKey, levelName: "orders", values: {}, kind: "static" });
    const state = refetch(loaded, [blank("banner"), order("1"), blank("gap"), order("2"), order("3")]);
    const across = run(state, press("1", "status"), shift("ArrowDown"));
    expect(cursorIn(across)).toEqual(["2", "status"]);
    expect(highlighted(across)).toEqual(["1: status", "gap: status", "2: status"]);
    expect(cursorIn(run(across, shift("ArrowUp"), shift("ArrowUp")))).toEqual(["1", "status"]);
    expect(cursorIn(run(state, press("3", "status"), shift("PageUp")))).toEqual(["1", "status"]);
  });

  it("is a rectangle, whichever corner the cursor is on, and a host reads its rows and columns", () => {
    const range = rangeOf(["3", "note"], ["2", "customer"]);
    expect(highlighted(range)).toEqual(["2: customer status note", "3: customer status note"]);
    expect(select(range, topics.cellRange())).toEqual({
      path: orders,
      from: 1,
      to: 3,
      firstColId: "customer",
      lastColId: "note",
    });
    const cursorAlone = run(loaded, press("2", "status"));
    expect(select(cursorAlone, topics.cellRange())).toEqual({
      path: orders,
      from: 1,
      to: 2,
      firstColId: "status",
      lastColId: "status",
    });
    expect(highlighted(cursorAlone)).toEqual([]);
    expect(select(loaded, topics.cellRange())).toBeNull();
  });

  it("goes by the keys of the cursor with Shift, and stops at the edges, where the key is taken", () => {
    const ends = (from: [RowKey, ColId], command: GridCommand) => cursorIn(run(loaded, press(...from), command));
    expect(ends(["2", "status"], shift("ArrowRight"))).toEqual(["2", "note"]);
    expect(ends(["2", "status"], shift("ArrowLeft"))).toEqual(["2", "customer"]);
    expect(ends(["2", "status"], shift("Home"))).toEqual(["2", "customer"]);
    expect(ends(["2", "status"], shift("End"))).toEqual(["2", "channel"]);
    const both = { hasShift: true, hasControl: true };
    expect(ends(["2", "status"], keyCommand("ArrowLeft", both))).toEqual(["2", "customer"]);
    expect(ends(["2", "status"], keyCommand("ArrowRight", both))).toEqual(["2", "channel"]);
    expect(ends(["4", "status"], keyCommand("ArrowUp", both))).toEqual(["1", "status"]);
    expect(ends(["2", "status"], keyCommand("ArrowDown", { hasShift: true, hasMeta: true }))).toEqual(
      ends(["2", "status"], keyCommand("End", both)),
    );
    expect(ends(["1", "status"], keyCommand("PageDown", { hasShift: true }, 2))).toEqual(["3", "status"]);
    expect(ends(["2", "status"], keyCommand("PageUp", { hasShift: true }, 9))).toEqual(["1", "status"]);
    expect(ends(["4", "status"], keyCommand("Home", both))).toEqual(["1", "status"]);
    expect(run(loaded, press("2", "status"), keyCommand("End", both)).cursor).toEqual(
      expect.objectContaining({ rangeStart: { at: "cell", rowId: orderId("2"), colId: "status" } }),
    );

    for (const [from, key] of [
      [["1", "customer"], "ArrowUp"],
      [["1", "customer"], "ArrowLeft"],
      [["1", "channel"], "ArrowRight"],
    ] as const) {
      const before = run(loaded, press(...(from as [RowKey, ColId])));
      const made = step(before, { kind: "command", command: shift(key) });
      expect(made.reply).toMatchObject({ isConsumed: true });
      expect(made.state).toBe(before);
    }
  });

  it("goes from an open order to the next order, and not into its lines", () => {
    const expanded = run(loaded, { do: "setDetailsExpanded", rowId: orderId("2"), isExpanded: true });
    const sku = { rowKey: "a", levelName: "lines", values: { sku: "a", status: "packed" } };
    const withLines = answerFetch(expanded, [sku]);
    const lines = LevelPath.child(orders, "2", "lines");
    expect(OpenLevels.isOpen(withLines.openLevels, lines)).toBe(true);
    const range = run(withLines, press("2", "status"), shift("ArrowDown"));
    expect(cursorIn(range)).toEqual(["3", "status"]);

    const intoLines = { do: "extendRange", rowId: RowId.createForEntity(lines, "a"), colId: "sku" } as const;
    expect(step(range, { kind: "command", command: intoLines }).reply).toEqual({
      ok: false,
      refusal: { why: "noRangeStart" },
    });
  });

  it("does not begin where the cursor is on no cell", () => {
    for (const state of [loaded, run(loaded, { do: "moveCursor", to: { rowId: orderId("1") } })]) {
      expect(step(state, { kind: "command", command: extendTo("2", "status") }).reply).toEqual({
        ok: false,
        refusal: { why: "noRangeStart" },
      });
    }
  });
});

describe("the cells read again when a range changes", () => {
  const range = rangeOf(["2", "status"], ["4", "status"]);
  /** The rows of which `command` has a cell read again that is not the cursor's, before or after. */
  const rowsReadAgain = (state: GridState, command: GridCommand) => {
    const { invalidation } = step(state, { kind: "command", command });
    return rowIdsIn(state)
      .filter((rowId) => isTopicCovered(invalidation, topics.cell(rowId, "channel")))
      .map(RowId.rowKey);
  };

  it("are those of the row that came in or left, and not those of a row that stays in it", () => {
    expect(rowsReadAgain(range, shift("ArrowDown"))).toEqual(["5"]);
    expect(rowsReadAgain(range, shift("ArrowUp"))).toEqual(["4"]);
    // The cursor goes past the first cell of the range, so order 1 comes in and those below order 2 leave.
    expect(rowsReadAgain(range, extendTo("1", "status"))).toEqual(["1", "3", "sub", "4"]);
  });

  it("are those of every row of it when its columns change, and when it is made or ends", () => {
    expect(rowsReadAgain(range, shift("ArrowRight"))).toEqual(["2", "3", "sub", "4"]);
    expect(rowsReadAgain(range, keyCommand("Escape"))).toEqual(["2", "3", "sub", "4"]);
    expect(rowsReadAgain(run(loaded, press("2", "status")), shift("ArrowDown"))).toEqual(["2", "3"]);
  });
});

describe("the end of a range", () => {
  const range = rangeOf(["2", "status"], ["4", "status"]);

  it("comes with an arrow, with a press, also on the cursor's own cell, and with Escape", () => {
    expect(highlighted(range)).toHaveLength(4);
    for (const command of [keyCommand("ArrowUp"), press("1", "note"), press("4", "status"), keyCommand("Escape")])
      expect(highlighted(run(range, command))).toEqual([]);
    // End leads nowhere from the last column, and is a plain move all the same.
    expect(highlighted(run(rangeOf(["2", "note"], ["2", "channel"]), keyCommand("End")))).toEqual([]);
    const escaped = run(range, keyCommand("Escape"));
    expect(cursorIn(escaped)).toEqual(["4", "status"]);
    // The second Escape is the page's, as it is with no range.
    expect(step(escaped, { kind: "command", command: keyCommand("Escape") }).reply).toMatchObject({
      isConsumed: false,
    });
  });

  it("does not come with a refetch: a row added between the ends is in it, and the ends stay in another order", () => {
    const added = refetch(range, [order("1"), order("2"), order("9"), order("3"), order("4"), order("5")]);
    expect(highlighted(added)).toEqual(["2: status", "9: status", "3: status", "4: status"]);
    const reversed = refetch(range, [order("5"), order("4"), order("3"), order("2"), order("1")]);
    expect(highlighted(reversed)).toEqual(["4: status", "3: status", "2: status"]);
  });

  it("comes when the row it began at is removed, or is hidden under a collapsed row", () => {
    const removing = run(range, { do: "removeRows", path: orders, rowKeys: ["2"] });
    expect(highlighted(removing)).toHaveLength(4);
    const removed = answerCommit(removing, { kind: "saved" });
    expect([highlighted(removed), cursorIn(removed)]).toEqual([[], ["4", "status"]]);

    const tree = refetch(loaded, [order("1"), order("2", 1), order("3")]);
    const fromChild = rangeOf(["2", "status"], ["1", "status"], tree);
    expect(highlighted(fromChild)).toEqual(["1: status", "2: status"]);
    const collapsed = run(fromChild, { do: "setRowExpanded", rowId: orderId("1"), isExpanded: false });
    expect([highlighted(collapsed), cursorIn(collapsed)]).toEqual([[], ["1", "status"]]);
  });

  it("comes with the user's own sort and page turn", () => {
    const query = { sort: [{ colId: "status", direction: "descending" }] } as const;
    expect(highlighted(run(range, { do: "setQuery", path: orders, query }))).toEqual([]);
    const paged = answerFetch(run(loaded, { do: "refetchWhenShown", path: orders }), ORDERS, {
      number: 1,
      isLast: false,
    });
    const onPage = rangeOf(["2", "status"], ["4", "status"], paged);
    expect(highlighted(onPage)).toHaveLength(4);
    expect(highlighted(run(onPage, { do: "setPage", path: orders, page: { number: 2 } }))).toEqual([]);
    // The query it has already leaves the rows and the range as they are.
    expect(highlighted(run(range, { do: "setQuery", path: orders, query: {} }))).toHaveLength(4);
  });

  it("does not come when a new row at one end of it is saved under another id", () => {
    const cells = [{ rowKey: RowId.rowKey(blankRowIdIn(loaded)), colId: "status", value: "s6" }];
    const added = run(loaded, { do: "writeCells", path: orders, cells });
    const onNewRow = { do: "press", rowId: newRowIdIn(added), colId: "status", isDouble: false } as const;
    const upwards = run(added, onNewRow, extendTo("5", "status"));
    expect(select(upwards, topics.cellRange())).toMatchObject({ from: 5, to: 7 });
    const saved = answerCommit(upwards, { kind: "saved", value: { node: order("6") } });
    expect(highlighted(saved)).toEqual(["5: status", "6: status"]);
  });
});

describe("an edit on a range", () => {
  const range = rangeOf(["2", "status"], ["4", "status"]);
  const editIdIn = (state: GridState) => Cursor.editOf(state.cursor)!.opened.editId;
  const typing = (state: GridState, value: unknown) => {
    const opened = run(state, keyCommand("s"));
    return run(opened, { do: "reportEditValue", editId: editIdIn(opened), report: { kind: "value", value } });
  };
  /** What Enter does in an editor that holds `value`. */
  const saveByEnter = (state: GridState, value: unknown) =>
    run(state, { do: "commitEdit", editId: editIdIn(state), value, then: "down" });

  it("fills its column when the editor saves, in one commit", () => {
    const filled = saveByEnter(typing(range, "shipped"), "shipped");
    expect(statusesIn(filled)).toEqual(["s1", "shipped", "shipped", "shipped", "s5"]);
    expect(commitsOut(filled).map((operations) => operations.length)).toEqual([3]);
  });

  it("saves nothing for a row that has the value already", () => {
    const withOneShipped = refetch(
      loaded,
      ORDERS.map((each) => (each.rowKey === "3" ? { ...each, values: { ...each.values, status: "shipped" } } : each)),
    );
    const filled = saveByEnter(typing(rangeOf(["2", "status"], ["4", "status"], withOneShipped), "shipped"), "shipped");
    expect(statusesIn(filled)).toEqual(["s1", "shipped", "shipped", "shipped", "s5"]);
    expect(commitsOut(filled).map((operations) => operations.length)).toEqual([2]);
  });

  it("fills its column with the last cell's value when Enter is pressed twice", () => {
    const opened = run(range, keyCommand("Enter"));
    expect(statusesIn(saveByEnter(opened, "s4"))).toEqual(["s1", "s4", "s4", "s4", "s5"]);
  });

  it("changes no other row when the editor is left, also when a value was typed", () => {
    for (const leave of [
      press("1", "note"),
      extendTo("1", "status"),
      shift("ArrowUp"),
      keyCommand("Tab", { pressedOn: "editor" }),
    ]) {
      expect(statusesIn(run(range, keyCommand("Enter"), leave))).toEqual(UNCHANGED);
      expect(statusesIn(run(typing(range, "shipped"), leave))).toEqual(["s1", "s2", "s3", "shipped", "s5"]);
    }
    // Focus that leaves the grid saves the edit without a value of the editor's.
    const typed = typing(range, "shipped");
    const left = run(typed, { do: "commitEdit", editId: editIdIn(typed) });
    expect(statusesIn(left)).toEqual(["s1", "s2", "s3", "shipped", "s5"]);
  });

  it("writes its own cell alone when the range is two columns wide", () => {
    const wide = rangeOf(["2", "status"], ["4", "note"]);
    const saved = saveByEnter(typing(wide, "late"), "late");
    expect(["2", "3", "4"].map((rowKey) => cellIn(saved, rowKey, "note").value)).toEqual(["n2", "n3", "late"]);
    expect(statusesIn(saved)).toEqual(UNCHANGED);
  });

  it("keeps what is typed in the blank row, and fills the rows above it", () => {
    const blankRowId = blankRowIdIn(loaded);
    const toBlank = run(loaded, press("5", "status"), { do: "extendRange", rowId: blankRowId, colId: "status" });
    const saved = saveByEnter(typing(toBlank, "shipped"), "shipped");
    expect(cellIn(saved, "5", "status").value).toBe("shipped");
    expect(select(saved, topics.cell(blankRowId, "status"))!.value).toBe("shipped");
  });
});

describe("Delete and Backspace", () => {
  it("clear the cursor's cell, and every cell of a range that can be edited and may be empty", () => {
    for (const key of ["Delete", "Backspace"]) {
      const one = run(loaded, press("2", "status"), keyCommand(key));
      expect(statusesIn(one)).toEqual(["s1", null, "s3", "s4", "s5"]);
      const wide = run(rangeOf(["1", "customer"], ["2", "channel"]), keyCommand(key));
      expect(select(wide, topics.rowValues(orderId("2")))).toMatchObject({
        customer: "c2",
        status: null,
        note: null,
        channel: "web",
      });
    }
  });

  it("are taken and write nothing on an empty cell, on one that may not be empty and on the blank row", () => {
    const emptied = answerCommit(run(loaded, press("2", "status"), keyCommand("Delete")), { kind: "saved" });
    const onBlank = run(loaded, { do: "press", rowId: blankRowIdIn(loaded), colId: "status", isDouble: false });
    for (const state of [emptied, run(loaded, press("2", "customer")), onBlank]) {
      const made = step(state, { kind: "command", command: keyCommand("Delete") });
      expect(made.reply).toMatchObject({ isConsumed: true });
      expect(made.state).toBe(state);
    }
  });
});

describe("a level with a row of every kind", () => {
  const heading: RowNode = {
    ...order("group"),
    kind: "group-header",
    group: { colId: "status", key: "open", label: "Open", count: 2 },
  };
  const headingId = RowId.create(orders, "group", "group");
  const computed: RowNode = { ...order("computed"), kind: "computed-record" };
  const blankLine: RowNode = { ...order("line"), kind: "static" };
  const blankLineId = RowId.create(orders, "static", "line");
  const subtotalId = RowId.create(orders, "summary", "sub");
  const ofEveryKind = refetch(loaded, [heading, order("1"), blankLine, computed, subtotal]);
  const entryRowId = newRowIdIn(ofEveryKind); // The subtotal is below it.

  /** The rows that Down comes to from the heading, until it goes around to it. */
  function rowsPassed(colId?: ColId): readonly RowId[] {
    const passed: RowId[] = [];
    let state = run(ofEveryKind, { do: "moveCursor", to: { rowId: headingId, colId } });
    for (let location = Cursor.locationOf(state.cursor); location.at !== "none" && !passed.includes(location.rowId);) {
      passed.push(location.rowId);
      state = run(state, keyCommand("ArrowDown"));
      location = Cursor.locationOf(state.cursor);
    }
    return passed;
  }

  it("has the cursor on the rows that can hold it, and selects, edits, writes and clears only those that allow it", () => {
    expect(rowIdsIn(ofEveryKind)).toEqual([
      headingId,
      orderId("1"),
      blankLineId,
      orderId("computed"),
      entryRowId,
      subtotalId,
    ]);
    expect(rowsPassed("status")).toEqual([headingId, orderId("1"), orderId("computed"), entryRowId, subtotalId]);
    expect(rowsPassed()).toEqual([headingId, orderId("1"), orderId("computed"), entryRowId]);

    const selected = run(ofEveryKind, { do: "setAllRowsSelected", path: orders, areSelected: true });
    const isSelected = (rowId: RowId) => select(selected, topics.row(rowId))!.isSelected;
    expect(rowIdsIn(selected).filter(isSelected)).toEqual([orderId("1"), orderId("computed")]);

    const isTaken = (command: GridCommand) => step(ofEveryKind, { kind: "command", command }).reply.ok;
    const opensEditor = (rowId: RowId) =>
      isTaken({ do: "openEdit", at: { rowId, colId: "status" }, start: { kind: "enter" } });
    const takesWrite = (rowId: RowId) =>
      isTaken({
        do: "writeCells",
        path: orders,
        cells: [{ rowKey: RowId.rowKey(rowId), colId: "status", value: "x" }],
      });
    expect(rowIdsIn(ofEveryKind).filter(opensEditor)).toEqual([orderId("1"), entryRowId]);
    expect(rowIdsIn(ofEveryKind).filter(takesWrite)).toEqual([orderId("1"), entryRowId]);

    const everyRow = run(
      ofEveryKind,
      { do: "press", rowId: headingId, colId: "status", isDouble: false },
      { do: "extendRange", rowId: subtotalId, colId: "status" },
    );
    expect(commitsOut(run(everyRow, keyCommand("Delete")))).toMatchObject([[{ rowKey: "1", value: null }]]);
  });
});

describe("a grid without ranges of cells", () => {
  const abilities = { writableLevelNames: ["orders"] };
  const created = createGridState(
    structure,
    false,
    abilities,
    true,
    {},
    {},
    "all",
    createInteraction({ cellSelection: "single" }),
  );
  const withoutRanges = answerFetch(created, ORDERS);

  it("moves the cursor by a key with Shift, as without it", () => {
    const moved = run(withoutRanges, press("2", "status"), shift("ArrowDown"));
    expect(cursorIn(moved)).toEqual(["3", "status"]);
    expect(highlighted(moved)).toEqual([]);
    expect(statusesIn(run(moved, keyCommand("Delete")))).toEqual(["s1", "s2", null, "s4", "s5"]);
  });

  it("refuses to extend one, and leaves the cursor", () => {
    const pressed = run(withoutRanges, press("2", "status"));
    const made = step(pressed, { kind: "command", command: extendTo("4", "status") });
    expect(made.reply).toEqual({ ok: false, refusal: { why: "selectsOneCell" } });
    expect(made.state).toBe(pressed);
  });
});
