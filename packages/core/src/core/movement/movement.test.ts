import { describe, expect, it } from "vitest";
import { keyCommand } from "../../../testing/customers-and-orders";
import { createModelSource, putNodes } from "../../../testing/model-source";
import { createSession, foldSession, type Session, type SessionStep } from "../../../testing/session";
import { select, topics } from "../../selectors";
import { LevelPath, RowId, type RowNode } from "../shared";
import type { GridCommand, GridStructure } from "../transition";

// What each key does, by example: customers Acme and Beta, Acme's orders SO-1001
// to SO-1003, and the lines of an order. `movement.fc.test.ts` holds the general rule.

const structure: GridStructure = {
  rootLevelName: "customers",
  levels: {
    customers: { columns: [{ id: "name", hasExpansionControl: true }, { id: "city" }], childLevels: ["orders"] },
    orders: {
      columns: [{ id: "order", hasExpansionControl: true }, { id: "total" }, { id: "status" }],
      childLevels: ["lines"],
    },
    lines: { columns: [{ id: "sku" }, { id: "qty" }], childLevels: [] },
  },
};
const node = (
  levelName: string,
  rowKey: string,
  childLevels?: RowNode["childLevels"],
  kind?: RowNode["kind"],
): RowNode => ({
  rowKey,
  levelName,
  values: {},
  ...(childLevels && { childLevels }),
  ...(kind && { kind }),
});
const lines = [node("lines", "bean"), node("lines", "filter")];
const order = (rowKey: string) => node("orders", rowKey, { lines });

const customers = LevelPath.root("customers");
const acme = RowId.createForEntity(customers, "acme");
const beta = RowId.createForEntity(customers, "beta");
const ordersOfAcme = LevelPath.child(customers, "acme", "orders");
const orderId = (number: number) => RowId.createForEntity(ordersOfAcme, `SO-${number}`);
const lineOf = (number: number, rowKey: string) =>
  RowId.createForEntity(LevelPath.child(ordersOfAcme, `SO-${number}`, "lines"), rowKey);
const source = createModelSource([
  node("customers", "acme", { orders: [order("SO-1001"), order("SO-1002"), order("SO-1003")] }),
  node("customers", "beta", { orders: [] }),
]);

const command = (made: GridCommand): SessionStep => ({ kind: "command", command: made });
const expand = (rowId: RowId): SessionStep => command({ do: "setDetailsExpanded", rowId, isExpanded: true });
const ANSWER: SessionStep = { kind: "answer" };
const cellLocation = (rowId: RowId, colId: string) => ({ at: "cell", rowId, colId });
const press = (rowId: RowId, colId: string): SessionStep => command({ do: "press", rowId, colId, isDouble: false });
const moveCursorToRow = (rowId: RowId): SessionStep => command({ do: "moveCursor", to: { rowId } });
const key = (...[name, modifiers, pageRowCount]: Parameters<typeof keyCommand>): SessionStep =>
  command(keyCommand(name, modifiers, pageRowCount));
const [DOWN, UP, RIGHT, LEFT] = ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"].map((name) => key(name));
const TAB = key("Tab");
const SHIFT_TAB = key("Tab", { hasShift: true });

/** Acme expanded, with its orders, and every order collapsed. */
const acmeExpanded = foldSession(createSession(structure, false, source), [ANSWER, expand(acme), ANSWER]);
const expandOrderAndLoadLines = (number: number) => foldSession(acmeExpanded, [expand(orderId(number)), ANSWER]);
const cursorAfter = (session: Session, ...steps: SessionStep[]) =>
  select(foldSession(session, steps).state, topics.cursor());
const isExpanded = (session: Session, rowId: RowId) => select(session.state, topics.row(rowId))?.isDetailsExpanded;

/** Presses `step`'s key where the steps before it left the cursor: whether the grid used it, and whether the state is the same object. */
function pressKey(session: Session, step: SessionStep) {
  const after = foldSession(session, [step]);
  const { reply } = after.transitions.at(-1)!.made;
  return { after, isConsumed: reply.ok && reply.isConsumed, isSameState: after.state === session.state };
}

describe("Down and Up", () => {
  it("go into the orders of an expanded customer and out to the next, each in the column last used in its level", () => {
    const used = foldSession(acmeExpanded, [press(orderId(1002), "total"), press(acme, "city")]);
    expect(cursorAfter(used, DOWN)).toEqual(cellLocation(orderId(1001), "total"));
    expect(cursorAfter(used, DOWN, UP)).toEqual(cellLocation(acme, "city"));
    expect(cursorAfter(used, DOWN, DOWN, DOWN, DOWN)).toEqual(cellLocation(beta, "city"));
  });

  it("enter a level not used before on its first column, and keep the column within a level", () => {
    expect(cursorAfter(acmeExpanded, press(acme, "city"), DOWN)).toEqual(cellLocation(orderId(1001), "order"));
    expect(cursorAfter(acmeExpanded, press(orderId(1001), "status"), DOWN)).toEqual(
      cellLocation(orderId(1002), "status"),
    );
  });

  it("go up from Beta to the last line of Acme's last order, and down from it to Beta", () => {
    const opened = expandOrderAndLoadLines(1003);
    expect(cursorAfter(opened, press(beta, "name"), UP)).toEqual(cellLocation(lineOf(1003, "filter"), "sku"));
    expect(cursorAfter(opened, press(lineOf(1003, "filter"), "sku"), DOWN)).toEqual(cellLocation(beta, "name"));
  });

  it("pass over orders that are still loading, that failed with no rows, and that are none, and over a collapsed customer's", () => {
    const loading = foldSession(createSession(structure, false, source), [ANSWER, expand(acme)]);
    const failed = foldSession(loading, [{ kind: "answer", isFailure: true }]);
    const empty = foldSession(createSession(structure, false, putNodes(source, ordersOfAcme, [])), [
      ANSWER,
      expand(acme),
      ANSWER,
    ]);
    const collapsed = foldSession(acmeExpanded, [
      command({ do: "setDetailsExpanded", rowId: acme, isExpanded: false }),
    ]);
    for (const session of [loading, failed, empty, collapsed]) {
      expect(cursorAfter(session, press(acme, "name"), DOWN)).toEqual(cellLocation(beta, "name"));
      expect(cursorAfter(session, press(beta, "name"), UP)).toEqual(cellLocation(acme, "name"));
    }
  });

  it("go through every level under a customer in schema order, over one with no rows", () => {
    const threeLevels: GridStructure = {
      rootLevelName: "customers",
      levels: {
        customers: { columns: [{ id: "name" }], childLevels: ["orders", "notes", "invoices"] },
        orders: { columns: [{ id: "order" }], childLevels: ["lines"] },
        lines: { columns: [{ id: "sku" }], childLevels: [] },
        notes: { columns: [{ id: "note" }], childLevels: [] },
        invoices: { columns: [{ id: "invoice" }], childLevels: [] },
      },
    };
    const childLevels = { orders: [order("SO-1001")], notes: [], invoices: [node("invoices", "INV-1")] };
    const model = createModelSource([node("customers", "acme", childLevels), node("customers", "beta", {})]);
    const loaded = foldSession(createSession(threeLevels, false, model), [
      ANSWER,
      expand(acme),
      ANSWER,
      ANSWER,
      ANSWER,
    ]);
    const opened = foldSession(loaded, [expand(orderId(1001)), ANSWER]);
    const invoice = RowId.createForEntity(LevelPath.child(customers, "acme", "invoices"), "INV-1");
    expect(cursorAfter(opened, press(lineOf(1001, "filter"), "sku"), DOWN)).toEqual(cellLocation(invoice, "invoice"));
    expect(cursorAfter(opened, press(invoice, "invoice"), DOWN)).toEqual(cellLocation(beta, "name"));
    expect(cursorAfter(opened, press(beta, "name"), UP)).toEqual(cellLocation(invoice, "invoice"));
    expect(cursorAfter(opened, press(invoice, "invoice"), UP)).toEqual(cellLocation(lineOf(1001, "filter"), "sku"));
  });

  it("go around from the grid's last row to its first and back", () => {
    const opened = expandOrderAndLoadLines(1003);
    expect(cursorAfter(opened, press(beta, "city"), DOWN)).toEqual(cellLocation(acme, "city"));
    const lastIsAcme = foldSession(opened, [
      { kind: "rowsChanged", path: customers, nodes: [source.rootNodes[0]] },
      ANSWER,
      ANSWER,
      ANSWER,
    ]);
    expect(cursorAfter(lastIsAcme, press(acme, "name"), UP)).toEqual(cellLocation(lineOf(1003, "filter"), "sku"));
  });

  it("stop on a summary row with a cursor on a cell, and pass over it with a cursor on the whole row", () => {
    const total = RowId.create(ordersOfAcme, "summary", "total");
    const nodes = [order("SO-1001"), node("orders", "total", undefined, "summary"), order("SO-1002")];
    const withTotal = foldSession(createSession(structure, false, putNodes(source, ordersOfAcme, nodes)), [
      ANSWER,
      expand(acme),
      ANSWER,
    ]);
    expect(cursorAfter(withTotal, press(orderId(1001), "order"), DOWN)).toEqual(cellLocation(total, "order"));
    expect(cursorAfter(withTotal, moveCursorToRow(orderId(1001)), DOWN)).toEqual({ at: "row", rowId: orderId(1002) });
    expect(cursorAfter(withTotal, moveCursorToRow(orderId(1002)), UP)).toEqual({ at: "row", rowId: orderId(1001) });
  });

  it("pass over a static row, such as a blank line, with a cursor on a cell and on the whole row", () => {
    const blank = (rowKey: string) => node("orders", rowKey, undefined, "static");
    const nodes = [blank("banner"), order("SO-1001"), blank("gap"), order("SO-1002"), blank("note")];
    const withBlanks = foldSession(createSession(structure, false, putNodes(source, ordersOfAcme, nodes)), [
      ANSWER,
      expand(acme),
      ANSWER,
    ]);
    expect(cursorAfter(withBlanks, press(acme, "name"), DOWN)).toEqual(cellLocation(orderId(1001), "order"));
    expect(cursorAfter(withBlanks, press(orderId(1001), "order"), DOWN)).toEqual(cellLocation(orderId(1002), "order"));
    expect(cursorAfter(withBlanks, press(orderId(1002), "order"), DOWN)).toEqual(cellLocation(beta, "name"));
    expect(cursorAfter(withBlanks, moveCursorToRow(orderId(1002)), UP)).toEqual({ at: "row", rowId: orderId(1001) });
  });
});

describe("Down and Up at the ends of a list in pages", () => {
  const setPageSize = (path: LevelPath, pageSize: number): SessionStep =>
    command({ do: "setQuery", path, query: { pageSize } });
  /** Page 1 of 2, which is Acme with its orders, and the lines of its last order. */
  const page1 = foldSession(expandOrderAndLoadLines(1003), [setPageSize(customers, 1), ANSWER]);
  /** Page 2, the last, which is Beta. */
  const page2 = foldSession(page1, [command({ do: "setPage", path: customers, page: { number: 2 } }), ANSWER]);
  const lastLine = lineOf(1003, "filter");
  const focusPager = (button: "next" | "previous") => ({
    kind: "dom",
    path: customers,
    request: { kind: "focusPager", button },
  });
  const noticesAfter = (session: Session, ...steps: SessionStep[]) =>
    foldSession(session, steps).transitions.at(-1)!.made.notices;

  it("lead to the pager of the root list where another page follows or comes before, and leave the cursor where it is", () => {
    const placesAndKeys = [
      { session: page1, place: press(lastLine, "sku"), step: DOWN, button: "next" },
      { session: page1, place: moveCursorToRow(lastLine), step: DOWN, button: "next" },
      { session: page2, place: press(beta, "city"), step: UP, button: "previous" },
    ] as const;
    for (const { session, place, step, button } of placesAndKeys) {
      const placed = foldSession(session, [place]);
      const { after, isConsumed } = pressKey(placed, step);
      expect(after.transitions.at(-1)!.made.notices).toEqual([focusPager(button)]);
      expect(isConsumed).toBe(true);
      expect(cursorAfter(after)).toEqual(cursorAfter(placed));
    }
  });

  it("go around as in a whole list where there is no page: Up on the first page and Down on the last", () => {
    expect(cursorAfter(page1, press(acme, "name"), UP)).toEqual(cellLocation(lastLine, "sku"));
    const twoOnPage2 = foldSession(
      createSession(structure, false, createModelSource(["a", "b", "c", "d"].map((key) => node("customers", key)))),
      [
        ANSWER,
        setPageSize(customers, 2),
        ANSWER,
        command({ do: "setPage", path: customers, page: { number: 2 } }),
        ANSWER,
      ],
    );
    const [c, d] = ["c", "d"].map((key) => RowId.createForEntity(customers, key));
    expect(cursorAfter(twoOnPage2, press(d, "name"), DOWN)).toEqual(cellLocation(c, "name"));
  });

  it("pass through the orders of a customer, though these have another page", () => {
    const pagedOrders = foldSession(acmeExpanded, [setPageSize(ordersOfAcme, 2), ANSWER]);
    expect(cursorAfter(pagedOrders, press(orderId(1002), "order"), DOWN)).toEqual(cellLocation(beta, "name"));
  });

  it("are the only keys that lead there: Tab, Page Down and Ctrl+End do what they do in a whole list", () => {
    const others = [TAB, SHIFT_TAB, key("PageDown"), key("PageUp"), key("End", { hasControl: true })];
    const places = [
      { session: page1, onCell: press(lastLine, "qty"), onRow: moveCursorToRow(lastLine) },
      { session: page2, onCell: press(beta, "name"), onRow: moveCursorToRow(beta) },
    ];
    for (const { session, onCell, onRow } of places)
      for (const place of [onCell, onRow])
        for (const step of others)
          expect(noticesAfter(session, place, step)).not.toContainEqual(
            expect.objectContaining({ request: expect.objectContaining({ kind: "focusPager" }) }),
          );
    expect(cursorAfter(page1, press(lastLine, "qty"), TAB)).toEqual(cellLocation(acme, "name"));
    expect(cursorAfter(page1, moveCursorToRow(lastLine), TAB)).toEqual({ at: "row", rowId: acme });
  });
});

describe("the other keys that move the cursor", () => {
  it("Right, Left, Home and End move along the row, and Right and Left go around in it", () => {
    const onStatus = foldSession(acmeExpanded, [press(orderId(1002), "status")]);
    expect(cursorAfter(onStatus, RIGHT)).toEqual(cellLocation(orderId(1002), "order"));
    expect(cursorAfter(onStatus, RIGHT, LEFT)).toEqual(cellLocation(orderId(1002), "status"));
    expect(cursorAfter(onStatus, LEFT)).toEqual(cellLocation(orderId(1002), "total"));
    expect(cursorAfter(onStatus, key("Home"))).toEqual(cellLocation(orderId(1002), "order"));
    expect(cursorAfter(onStatus, key("Home"), key("End"))).toEqual(cellLocation(orderId(1002), "status"));
  });

  it("Tab and Shift+Tab go on from the row's edge to the row beside it, into orders and out, and around the grid", () => {
    expect(cursorAfter(acmeExpanded, press(orderId(1002), "status"), TAB)).toEqual(
      cellLocation(orderId(1003), "order"),
    );
    expect(cursorAfter(acmeExpanded, press(orderId(1003), "order"), SHIFT_TAB)).toEqual(
      cellLocation(orderId(1002), "status"),
    );
    // Also when another column was used among orders last.
    expect(cursorAfter(acmeExpanded, press(orderId(1002), "total"), press(acme, "city"), TAB)).toEqual(
      cellLocation(orderId(1001), "order"),
    );
    expect(cursorAfter(acmeExpanded, press(orderId(1001), "order"), SHIFT_TAB)).toEqual(cellLocation(acme, "city"));
    expect(cursorAfter(acmeExpanded, press(beta, "city"), TAB)).toEqual(cellLocation(acme, "name"));
    expect(cursorAfter(acmeExpanded, press(acme, "name"), SHIFT_TAB)).toEqual(cellLocation(beta, "city"));
  });

  it("Ctrl or Cmd with Home, End, Up and Down go to the grid's first row and to the last under its last customer", () => {
    const onlyAcme = foldSession(createSession(structure, false, createModelSource([source.rootNodes[0]])), [
      ANSWER,
      expand(acme),
      ANSWER,
      expand(orderId(1003)),
      ANSWER,
    ]);
    const onOrder = foldSession(onlyAcme, [press(orderId(1002), "total")]);
    for (const held of [{ hasControl: true }, { hasMeta: true }]) {
      for (const name of ["End", "ArrowDown"])
        expect(cursorAfter(onOrder, key(name, held))).toEqual(cellLocation(lineOf(1003, "filter"), "sku"));
      for (const name of ["Home", "ArrowUp"])
        expect(cursorAfter(onOrder, key(name, held))).toEqual(cellLocation(acme, "name"));
    }
  });

  it("Ctrl with Left and Right go to the first and last column of the row, and with Cmd they are left to the browser", () => {
    const onOrder = foldSession(acmeExpanded, [press(orderId(1002), "total")]);
    expect(cursorAfter(onOrder, key("ArrowLeft", { hasControl: true }))).toEqual(cellLocation(orderId(1002), "order"));
    expect(cursorAfter(onOrder, key("ArrowRight", { hasControl: true }))).toEqual(
      cellLocation(orderId(1002), "status"),
    );
    for (const held of [{ hasMeta: true }, { hasMeta: true, hasShift: true }]) {
      for (const name of ["ArrowLeft", "ArrowRight"])
        expect(pressKey(onOrder, key(name, held))).toMatchObject({ isConsumed: false, isSameState: true });
    }
  });

  it("Page Down and Page Up move as many rows as a page has, and stop at the edge", () => {
    const onAcme = foldSession(expandOrderAndLoadLines(1001), [press(acme, "name")]);
    // SO-1001, its two lines, SO-1002.
    expect(cursorAfter(onAcme, key("PageDown", {}, 4))).toEqual(cellLocation(orderId(1002), "order"));
    expect(cursorAfter(onAcme, key("PageDown", {}, 4), key("PageUp", {}, 3))).toEqual(
      cellLocation(orderId(1001), "order"),
    );
    expect(cursorAfter(onAcme, key("PageDown", {}, 50))).toEqual(cellLocation(beta, "name"));
    expect(cursorAfter(onAcme, key("PageDown", {}, 50), key("PageUp", {}, 50))).toEqual(cellLocation(acme, "name"));
  });

  it("take focus and scroll the cursor's cell into view", () => {
    const { made } = foldSession(acmeExpanded, [press(orderId(1001), "order"), DOWN]).transitions.at(-1)!;
    expect(made.notices).toEqual([
      { kind: "dom", path: ordersOfAcme, request: { kind: "focusCursor" } },
      { kind: "dom", path: ordersOfAcme, request: { kind: "reveal", rowId: orderId(1002), colId: "order" } },
      { kind: "cursorChanged", location: cellLocation(orderId(1002), "order") },
    ]);
  });

  it("place the cursor on the first cell while there is none, in a grid that has rows", () => {
    for (const step of [DOWN, UP, TAB, key("PageDown"), key("End", { hasControl: true })]) {
      expect(pressKey(acmeExpanded, step).isConsumed).toBe(true);
      expect(cursorAfter(acmeExpanded, step)).toEqual(cellLocation(acme, "name"));
    }
    expect(cursorAfter(createSession(structure, false, source), DOWN)).toEqual({ at: "none" });
  });
});

describe("Space and Enter", () => {
  it("show and hide an order's lines from the cell that draws the expansion control, and leave the cursor there", () => {
    const onOrder = foldSession(acmeExpanded, [press(orderId(1002), "order")]);
    const shown = pressKey(onOrder, key(" "));
    expect([shown.isConsumed, isExpanded(shown.after, orderId(1002))]).toEqual([true, true]);
    expect(cursorAfter(shown.after)).toEqual(cellLocation(orderId(1002), "order"));
    const hidden = pressKey(shown.after, key("Enter"));
    expect([hidden.isConsumed, isExpanded(hidden.after, orderId(1002))]).toEqual([true, false]);
  });

  it("are left to the page on another cell, with another key held, and with no cursor", () => {
    const total = RowId.create(customers, "summary", "total");
    const withTotal = foldSession(expandOrderAndLoadLines(1002), [
      {
        kind: "rowsChanged",
        path: customers,
        nodes: [...source.rootNodes, node("customers", "total", undefined, "summary")],
      },
      ANSWER,
    ]);
    const places = [
      press(orderId(1002), "total"),
      press(lineOf(1002, "bean"), "sku"),
      moveCursorToRow(orderId(1002)),
      command({ do: "moveCursor", to: null }),
    ];
    for (const place of places) {
      for (const name of [" ", "Enter"])
        expect(pressKey(foldSession(withTotal, [place]), key(name))).toMatchObject({
          isConsumed: false,
          isSameState: true,
        });
    }
    // In the column with the control Space is the control's on every row, though this one has nothing to expand.
    const onTotal = foldSession(withTotal, [press(total, "name")]);
    expect(pressKey(onTotal, key(" "))).toMatchObject({ isConsumed: true, isSameState: true });
    expect(pressKey(onTotal, key("Enter"))).toMatchObject({ isConsumed: false, isSameState: true });
    // Shift+Space is for selecting rows.
    for (const held of [{ hasControl: true }, { hasAlt: true }, { hasMeta: true }]) {
      expect(pressKey(foldSession(withTotal, [press(orderId(1002), "order")]), key(" ", held))).toMatchObject({
        isConsumed: false,
        isSameState: true,
      });
    }
  });
});

describe("a cursor on a whole row", () => {
  it("expands and collapses its row with Right and Left, and is used up only on a row that can", () => {
    const onOrder = foldSession(acmeExpanded, [moveCursorToRow(orderId(1002))]);
    const expanded = pressKey(onOrder, RIGHT);
    expect([expanded.isConsumed, isExpanded(expanded.after, orderId(1002))]).toEqual([true, true]);
    expect(pressKey(expanded.after, RIGHT)).toMatchObject({ isConsumed: true, isSameState: true });
    expect(isExpanded(pressKey(expanded.after, LEFT).after, orderId(1002))).toBe(false);
    const onLine = foldSession(expandOrderAndLoadLines(1002), [moveCursorToRow(lineOf(1002, "bean"))]);
    expect(pressKey(onLine, RIGHT)).toMatchObject({ isConsumed: false, isSameState: true });
    // With Ctrl they go along the cells of a row, and here there are none to go along.
    for (const name of ["ArrowLeft", "ArrowRight"]) {
      const held = key(name, { hasControl: true });
      expect(pressKey(onOrder, held)).toMatchObject({ isConsumed: false, isSameState: true });
    }
  });

  it("has no cells to go along: Home and End do nothing, and Tab and Shift+Tab go to the next and previous row, and around", () => {
    const onOrder = foldSession(acmeExpanded, [moveCursorToRow(orderId(1002))]);
    for (const name of ["Home", "End"])
      expect(pressKey(onOrder, key(name))).toMatchObject({ isConsumed: true, isSameState: true });
    expect(cursorAfter(acmeExpanded, moveCursorToRow(orderId(1002)), SHIFT_TAB)).toEqual({
      at: "row",
      rowId: orderId(1001),
    });
    expect(cursorAfter(acmeExpanded, moveCursorToRow(acme), TAB)).toEqual({ at: "row", rowId: orderId(1001) });
    expect(cursorAfter(acmeExpanded, moveCursorToRow(acme), SHIFT_TAB)).toEqual({ at: "row", rowId: beta });
    expect(cursorAfter(acmeExpanded, moveCursorToRow(beta), TAB)).toEqual({ at: "row", rowId: acme });
  });
});

describe("a key pressed on the grid as a whole", () => {
  it("moves the cursor as on its cell or row, and does nothing else there", () => {
    const onGrid = { pressedOn: "grid" } as const;
    const onOrder = foldSession(acmeExpanded, [press(orderId(1002), "order")]);
    expect(cursorAfter(onOrder, key("ArrowDown", onGrid))).toEqual(cellLocation(orderId(1003), "order"));
    for (const name of [" ", "Enter"])
      expect(pressKey(onOrder, key(name, onGrid))).toMatchObject({ isConsumed: false, isSameState: true });
    // Right moves along cells, but expands a whole row.
    const onOrderRow = foldSession(acmeExpanded, [moveCursorToRow(orderId(1002))]);
    expect(cursorAfter(onOrderRow, key("ArrowDown", onGrid))).toEqual({ at: "row", rowId: orderId(1003) });
    expect(pressKey(onOrderRow, key("ArrowRight", onGrid))).toMatchObject({ isConsumed: false, isSameState: true });
  });
});

describe("a key that changes nothing", () => {
  it("is still used by the grid when it would move the cursor, so that the page does not scroll", () => {
    const onBeta = foldSession(acmeExpanded, [press(beta, "name")]);
    for (const step of [key("PageDown"), key("End", { hasControl: true }), key("Home")]) {
      expect(pressKey(onBeta, step)).toMatchObject({ isConsumed: true, isSameState: true });
    }
  });

  it("is left to the page when the grid does not know it", () => {
    const onOrder = foldSession(acmeExpanded, [press(orderId(1002), "order")]);
    const unknown = [
      key("x"),
      key("Escape"),
      key("constructor"),
      key("ArrowDown", { hasAlt: true }),
      key("ArrowUp", { hasAlt: true }),
      key("ArrowLeft", { hasMeta: true }),
      key("ArrowDown", { hasShift: true, hasAlt: true }),
    ];
    for (const step of unknown)
      expect(pressKey(onOrder, step), JSON.stringify(step)).toMatchObject({ isConsumed: false, isSameState: true });
  });
});

describe("what a key reads", () => {
  /**
   * `customerCount` customers with ten orders each, all expanded and loaded, and `summaryCount` summary rows after
   * the first order of customer c1. `rowReadCount` says how many rows a key reads: those whose kind is asked, which
   * it must be before the cursor lands on a row or passes over it.
   */
  function createCountedGrid({ customerCount, summaryCount = 0 }: { customerCount: number; summaryCount?: number }) {
    const read = new Set<RowNode>();
    const counted = (
      levelName: string,
      rowKey: string,
      kind: "record" | "summary",
      childLevels?: RowNode["childLevels"],
    ): RowNode => ({
      rowKey,
      levelName,
      values: {},
      childLevels,
      get kind() {
        read.add(this);
        return kind;
      },
    });
    const range = (count: number) => Array.from({ length: count }, (_, index) => index);
    const nodes = range(customerCount).map((customerIndex) => {
      const orders = range(10).map((index) => counted("orders", `o${index}`, "record"));
      if (customerIndex === 1)
        orders.splice(1, 0, ...range(summaryCount).map((index) => counted("orders", `s${index}`, "summary")));
      return counted("customers", `c${customerIndex}`, "record", { orders });
    });
    const customersLoaded = foldSession(createSession(structure, false, createModelSource(nodes)), [ANSWER]);
    const expanded = foldSession(customersLoaded, [
      command({ do: "setAllDetailsExpanded", path: customers, areExpanded: true }),
    ]);
    const loaded = foldSession(
      expanded,
      Array.from({ length: customerCount }, () => ANSWER),
    );
    return {
      rowReadCount(place: SessionStep, step: SessionStep): number {
        const placed = foldSession(loaded, [place]);
        read.clear();
        foldSession(placed, [step]);
        return read.size;
      },
    };
  }
  const customer = (rowKey: string) => RowId.createForEntity(customers, rowKey);
  const orderOf = (customerKey: string, rowKey: string) =>
    RowId.createForEntity(LevelPath.child(customers, customerKey, "orders"), rowKey);

  it("is as little among 500 expanded customers as among 10", () => {
    const few = createCountedGrid({ customerCount: 10 });
    const many = createCountedGrid({ customerCount: 500 });
    const moves: [SessionStep, SessionStep][] = [
      [press(customer("c1"), "name"), DOWN], // Into its orders.
      [press(orderOf("c1", "o4"), "order"), DOWN], // Along them.
      [press(orderOf("c1", "o9"), "order"), DOWN], // Out to the next customer.
      [press(customer("c2"), "name"), UP], // Into the orders above, from the end.
      [press(customer("c1"), "name"), key("End", { hasControl: true })],
      [press(customer("c0"), "name"), UP], // Around to the last row.
    ];
    for (const [place, step] of moves) {
      expect(few.rowReadCount(place, step)).toBeLessThanOrEqual(4);
      expect(many.rowReadCount(place, step)).toBe(few.rowReadCount(place, step));
    }
  });

  it("is one row for each row passed over", () => {
    const fromFirstOrder = [moveCursorToRow(orderOf("c1", "o0")), DOWN] as const;
    const withNone = createCountedGrid({ customerCount: 3 }).rowReadCount(...fromFirstOrder);
    expect(createCountedGrid({ customerCount: 3, summaryCount: 500 }).rowReadCount(...fromFirstOrder)).toBe(
      withNone + 500,
    );
  });
});
