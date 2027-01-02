// What the property tests of the laws share: a small schema of customers with
// orders with lines, and the steps they generate over it. Row keys are few so
// that steps often meet the rows they were made for. There are three levels so
// that a level with expanded rows can itself be hidden. Among the orders are a
// computed record, a static row and a summary: every cursor passes over the static
// row, and one on a whole row over the summary too.
// The steps start with every level flat, and rows that change later may come with
// depths, so that customers and orders stand under one another and a collapsed one
// hides others.
//
// A step is generated before the state it will run on exists, so it names what
// it means by a pick: "the nth open level", "the nth row of it". `stepOf` reads
// the pick against the state that is there. Some picks name nothing, and a
// step with one is refused, as is one that names a row with no details.

import fc from "fast-check";
import { Cursor, type EditReport } from "../src/core/cursor";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import { LevelPath, RowId, type CellEditGesture, type RowNode } from "../src/core/shared";
import type { GridCommand, GridState } from "../src/core/transition";
import { createModelSource, type CommitAnswer, type ModelQuery } from "./model-source";
import type { SessionStep } from "./session";

const EVERY_GESTURE: readonly CellEditGesture[] = ["enter", "type", "doubleClick", "tab"];

/** A city is edited like a checkbox, on which Tab opens no editor, and an order's status is not edited. A line's columns have editors, in a level that cannot be written. The lines cannot be selected. Every level takes new rows as far as the schema says, so customers and orders do and lines do not. */
export const structure: GridStructure = {
  rootLevelName: "customers",
  levels: {
    customers: {
      columns: [
        { id: "name", hasExpansionControl: true, edit: { startsOn: EVERY_GESTURE } },
        { id: "city", edit: { startsOn: ["enter", "type", "doubleClick"] } },
      ],
      childLevels: ["orders"],
      options: { canCreateDrafts: true },
    },
    orders: {
      columns: [{ id: "total", hasExpansionControl: true, edit: { startsOn: EVERY_GESTURE } }, { id: "status" }],
      childLevels: ["lines"],
      options: { canCreateDrafts: true },
    },
    lines: {
      columns: [{ id: "sku", edit: { startsOn: EVERY_GESTURE } }, { id: "qty" }],
      childLevels: [],
      options: { canCreateDrafts: true, areRowsSelectable: false },
    },
  },
};

const CUSTOMER_KEYS = ["A", "B", "C", "D"];
const ORDER_KEYS = ["7", "8"];
/** The two orders, a computed record between them and a static row and a summary after them. */
const ORDER_KEYS_OF_EVERY_KIND = ["7", "computed", "8", "static", "summary"];
const LINE_KEYS = ["a", "b"];
export const customersPath = LevelPath.root("customers");

/** A row with the same key and other values is a row that changed where it is: `revision` makes the difference. */
const line = (rowKey: string, revision = 0): RowNode => ({
  rowKey,
  levelName: "lines",
  values: { sku: rowKey, qty: 1 + revision },
});
const linesOfAnOrder = (revision = 0): readonly RowNode[] => LINE_KEYS.map((key) => line(key, revision));
/** Order 7 and the computed record have two lines, and order 8 none. */
const order = (rowKey: string, revision = 0): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total: 10 + revision, status: "Open" },
  ...(rowKey === "computed" && { kind: "computed-record" }),
  ...(rowKey === "summary" || rowKey === "static"
    ? { kind: rowKey }
    : { childLevels: { lines: rowKey === "8" ? [] : linesOfAnOrder(revision) } }),
});
const customer = (rowKey: string, orderKeys: readonly string[], revision = 0): RowNode => ({
  rowKey,
  levelName: "customers",
  values: { name: `${rowKey}${revision}`, city: "Kochi" },
  childLevels: { orders: orderKeys.map((key) => order(key, revision)) },
});

/** Every customer has orders but one, and the last has two. Customers and orders can be written, and lines cannot. */
export const initialSource = createModelSource(
  [customer("A", ["7"]), customer("B", ["7"]), customer("C", []), customer("D", ORDER_KEYS)],
  {
    writableLevelNames: ["customers", "orders"],
  },
);

/** `customerCount` customers, each with one order, which has two lines. */
export function createCustomersWithOneOrder(customerCount: number): readonly RowNode[] {
  return Array.from({ length: customerCount }, (_, index) => customer(`C${index}`, ["7"]));
}

/** A step as it is generated, before the state it will run on is known. */
export type GeneratedStep =
  | {
      readonly do: "setDetailsExpanded";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly isExpanded: boolean;
    }
  | { readonly do: "refetchWhenShown" | "refetchImmediate"; readonly levelPick: number }
  /** The queries are few, so that a level is often asked for the one it has. */
  | { readonly do: "setQuery"; readonly levelPick: number; readonly query: ModelQuery }
  /** There is no page 0, so that one is refused. */
  | { readonly do: "setPage"; readonly levelPick: number; readonly number: number }
  /** `refetchImmediate` of the level under a row, which was often never opened. */
  | { readonly do: "refetchImmediateUnderRow"; readonly levelPick: number; readonly rowPick: number }
  /** `focusRow` to an order of a customer, or to the line `lineKey` of it, whose levels were often never opened. */
  | {
      readonly do: "focusRow";
      readonly customerKey: string;
      readonly orderKey: string;
      readonly lineKey: string | null;
    }
  | { readonly do: "cancelFocusRow" }
  /** `levelPick` 8 names the whole grid, and 9 a level that is not open. */
  | { readonly do: "setAllDetailsExpanded"; readonly levelPick: number; readonly areExpanded: boolean }
  /** The rows under a row of its own level, of which a flat one has none. */
  | {
      readonly do: "setRowExpanded";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly isExpanded: boolean;
    }
  /** `levelPick` is as for `setAllDetailsExpanded`. */
  | { readonly do: "setAllRowsExpanded"; readonly levelPick: number; readonly areExpanded: boolean }
  | { readonly do: "dispose" }
  /** Lets an effect report, or fail. `isLate`: if one that is out is no longer listed, that one. */
  | {
      readonly do: "answer";
      readonly effectPick: number;
      readonly isFailure: boolean;
      readonly isLate: boolean;
      readonly commitAnswer?: CommitAnswer;
    }
  /** Delivers an answer that was delivered before, once more. */
  | { readonly do: "answerAgain"; readonly answerPick: number }
  | { readonly do: "rowsChanged"; readonly levelPick: number; readonly rows: GeneratedRows }
  /**
   * The host moves the cursor. `columnPick` 0 names the level's first column, 1 the whole
   * row, 2 a column no level has and 3 the level's last; `levelPick` 9 with `rowPick` 9 moves it nowhere.
   */
  | { readonly do: "moveCursor"; readonly levelPick: number; readonly rowPick: number; readonly columnPick: number }
  /** Writes cells of one row. `columnPick` is as for `moveCursor`, without the whole row. */
  | {
      readonly do: "writeCells";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly cells: readonly { readonly columnPick: 0 | 2 | 3; readonly value: number }[];
    }
  /** Adds a new row with a value in the level's first column and one of no column, or with none. */
  | { readonly do: "addDraft"; readonly levelPick: number; readonly value?: number }
  /** Sends the row that is `rowPickAboveEntryRow` above the level's entry row, or above its last row where it has none: 0 is that row, and the new rows are above it. */
  | { readonly do: "submitDraft"; readonly levelPick: number; readonly rowPickAboveEntryRow: number }
  /** Removes rows of any kind, of which two may be the same. */
  | { readonly do: "removeRows"; readonly levelPick: number; readonly rowPicks: readonly number[] }
  /** Opens an editor on the first cell of the level's entry row, or of its last row where it has none. */
  | { readonly do: "openEditInEntryRow"; readonly levelPick: number }
  /** Retries or cancels a write: one of those that failed, else one that is being saved or waits to be, which is refused or is not. */
  | { readonly do: "retryWrite" | "cancelWrite"; readonly writePick: number }
  /** A press on the cell of the level's first column. */
  | { readonly do: "press"; readonly levelPick: number; readonly rowPick: number; readonly isDouble: boolean }
  /** Extends the range to the cell of the level's first column. It is refused unless the cursor is in that level. */
  | { readonly do: "extendRange"; readonly levelPick: number; readonly rowPick: number }
  /** Selects or deselects one row, of any kind. */
  | {
      readonly do: "setRowsSelected";
      readonly levelPick: number;
      readonly rowPick: number;
      readonly areSelected: boolean;
    }
  /** `levelPick` 8 deselects every row of the grid, and 9 names a level that is not open. */
  | { readonly do: "setAllRowsSelected"; readonly levelPick: number; readonly areSelected: boolean }
  /** Opens an editor on a cell as `writeCells` names one, or with `levelPick` 9 on the cursor's. */
  | { readonly do: "openEdit"; readonly levelPick: number; readonly rowPick: number; readonly columnPick: 0 | 2 | 3 }
  /** The next three are of the open edit, or with `isStale` of the one before it. */
  | { readonly do: "reportEditValue"; readonly isStale: boolean; readonly report: EditReport }
  | {
      readonly do: "commitEdit";
      readonly isStale: boolean;
      readonly value?: number;
      readonly then?: "stay" | "down" | "next";
    }
  | { readonly do: "cancelEdit"; readonly isStale: boolean }
  /** A key, with the cursor wherever it is. */
  | KeyCommand;

type KeyCommand = Extract<GridCommand, { readonly do: "pressKey" }>;

type GeneratedRows =
  | "fails"
  | "noRows"
  | {
      readonly customers: readonly string[];
      readonly orders: readonly string[];
      readonly revision: number;
      /** How far in the rows of each level stand, in turn, over again when there are more rows. All at the top if left out. */
      readonly depths?: readonly number[];
    }
  /** Rows as the host should not give them. */
  | { readonly notRows: unknown };

const notRows = fc.constantFrom<unknown>(
  null,
  7,
  "rows",
  {},
  [{ rowKey: "A", levelName: "customers", values: 7 }],
  [customer("A", []), customer("A", [])],
  [{ rowKey: "", levelName: "customers", values: {} }],
);

/** `key` pressed with the modifiers named. */
export const keyCommand = (
  key: string,
  modifiers: Partial<Pick<KeyCommand, "pressedOn" | "hasShift" | "hasControl" | "hasAlt" | "hasMeta">> = {},
  pageRowCount = 3,
): KeyCommand => ({
  do: "pressKey",
  key,
  pressedOn: "cursor",
  hasShift: false,
  hasControl: false,
  hasAlt: false,
  hasMeta: false,
  ...modifiers,
  pageRowCount,
});

/** Mostly the plain moves, so that the cursor walks from row to row and in and out of the levels under them. */
const generatedKey: fc.Arbitrary<KeyCommand> = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom("ArrowDown", "ArrowUp").map((key) => keyCommand(key)) },
  { weight: 4, arbitrary: fc.constantFrom("ArrowRight", "ArrowLeft", "Home", "End").map((key) => keyCommand(key)) },
  { weight: 4, arbitrary: fc.boolean().map((hasShift) => keyCommand("Tab", { hasShift })) },
  {
    weight: 4,
    arbitrary: fc
      .tuple(fc.constantFrom("PageDown", "PageUp"), fc.integer({ min: 1, max: 6 }))
      .map(([key, pageRowCount]) => keyCommand(key, {}, pageRowCount)),
  },
  { weight: 3, arbitrary: fc.constantFrom("Home", "End").map((key) => keyCommand(key, { hasControl: true })) },
  { weight: 6, arbitrary: fc.constantFrom(" ", "Enter", "5").map((key) => keyCommand(key)) },
  {
    weight: 6,
    arbitrary: fc
      .tuple(fc.constantFrom("Tab", "Tab", "Tab", "ArrowDown", "Enter"), fc.boolean())
      .map(([key, hasShift]) => keyCommand(key, { pressedOn: "editor", hasShift })),
  },
  {
    weight: 6,
    arbitrary: fc
      .constantFrom("ArrowDown", "ArrowDown", "ArrowUp", "ArrowRight", "End", "PageDown")
      .map((key) => keyCommand(key, { hasShift: true })),
  },
  { weight: 3, arbitrary: fc.constantFrom("Delete", "Backspace", "Escape").map((key) => keyCommand(key)) },
  { weight: 2, arbitrary: fc.constant(keyCommand(" ", { hasShift: true })) },
  // Keys the grid leaves to the page. Escape is one when there is no range.
  {
    weight: 1,
    arbitrary: fc.constantFrom(
      keyCommand("ArrowDown", { hasAlt: true }),
      keyCommand("F2"),
      keyCommand("x", { pressedOn: "grid" }),
      keyCommand("Escape"),
    ),
  },
);

const generatedReport: fc.Arbitrary<EditReport> = fc.oneof(
  { weight: 6, arbitrary: fc.nat(3).map((value) => ({ kind: "value" as const, value })) },
  { weight: 1, arbitrary: fc.constant({ kind: "nothing" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "unparsed" as const }) },
);
/** Mostly of the open edit. */
const generatedIsStale = fc.nat(9).map((pick) => pick === 0);
/** What an editor and a host send of an edit. Its report is the most frequent: without one an edit has nothing to save. */
const generatedEditStep: fc.Arbitrary<GeneratedStep> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant("openEdit" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
      columnPick: fc.constantFrom<0 | 2 | 3>(0, 0, 0, 3, 2),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("reportEditValue" as const),
      isStale: generatedIsStale,
      report: generatedReport,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("commitEdit" as const),
      isStale: generatedIsStale,
      value: fc.option(fc.nat(3), { nil: undefined }),
      then: fc.constantFrom(undefined, "stay" as const, "down" as const, "next" as const),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("cancelEdit" as const), isStale: generatedIsStale }) },
);

/** Mostly all of them, so that rows are often the same rows with other values. */
const allOrSome = (keys: readonly string[]) =>
  fc.oneof({ weight: 3, arbitrary: fc.constant(keys) }, { weight: 1, arbitrary: fc.subarray([...keys]) });

const generatedStep: fc.Arbitrary<GeneratedStep> = fc.oneof(
  {
    weight: 18,
    arbitrary: fc.record({
      do: fc.constant("setDetailsExpanded" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
      isExpanded: fc.boolean(),
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({ do: fc.constantFrom("refetchWhenShown", "refetchImmediate"), levelPick: fc.nat(9) }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("setQuery" as const),
      levelPick: fc.nat(3),
      query: fc.constantFrom<ModelQuery>({}, { leavesOut: "A" }, { leavesOut: "7" }, { pageSize: 1 }, { pageSize: 2 }),
    }),
  },
  {
    weight: 8,
    arbitrary: fc.record({ do: fc.constant("setPage" as const), levelPick: fc.nat(3), number: fc.nat(3) }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("refetchImmediateUnderRow" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("focusRow" as const),
      customerKey: fc.constantFrom(...CUSTOMER_KEYS),
      orderKey: fc.constantFrom(...ORDER_KEYS_OF_EVERY_KIND),
      lineKey: fc.constantFrom(null, ...LINE_KEYS),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ do: "cancelFocusRow" as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("setAllDetailsExpanded" as const),
      levelPick: fc.nat(9),
      areExpanded: fc.boolean(),
    }),
  },
  {
    weight: 14,
    arbitrary: fc.record({
      do: fc.constant("setRowExpanded" as const),
      levelPick: fc.nat(2),
      rowPick: fc.nat(4),
      isExpanded: fc.boolean(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("setAllRowsExpanded" as const),
      levelPick: fc.nat(9),
      areExpanded: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ do: "dispose" as const }) },
  {
    weight: 24,
    arbitrary: fc.record({
      do: fc.constant("answer" as const),
      effectPick: fc.nat(9),
      isFailure: fc.oneof({ weight: 4, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
      isLate: fc.boolean(),
      commitAnswer: fc.constantFrom<CommitAnswer>("saved", "saved", "saved", "refused", "unclear", "unclearButSaved"),
    }),
  },
  {
    weight: 16,
    arbitrary: fc.record({
      do: fc.constant("writeCells" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
      cells: fc.array(
        fc.record({
          columnPick: fc.oneof(
            { weight: 12, arbitrary: fc.constantFrom<0 | 3>(0, 3) },
            { weight: 1, arbitrary: fc.constant<2>(2) },
          ),
          value: fc.nat(3),
        }),
        { maxLength: 3 },
      ),
    }),
  },
  { weight: 8, arbitrary: fc.record({ do: fc.constantFrom("retryWrite", "cancelWrite"), writePick: fc.nat(9) }) },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant("addDraft" as const),
      levelPick: fc.nat(9),
      value: fc.option(fc.nat(3), { nil: undefined }),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("submitDraft" as const),
      levelPick: fc.nat(9),
      rowPickAboveEntryRow: fc.nat(2),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("removeRows" as const),
      levelPick: fc.nat(9),
      rowPicks: fc.array(fc.nat(8), { minLength: 1, maxLength: 3 }),
    }),
  },
  { weight: 4, arbitrary: fc.record({ do: fc.constant("answerAgain" as const), answerPick: fc.nat(9) }) },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant("moveCursor" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
      columnPick: fc.nat(3),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("press" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
      isDouble: fc.boolean(),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({ do: fc.constant("extendRange" as const), levelPick: fc.nat(9), rowPick: fc.nat(9) }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("setRowsSelected" as const),
      levelPick: fc.nat(9),
      rowPick: fc.nat(9),
      areSelected: fc.boolean(),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant("setAllRowsSelected" as const),
      levelPick: fc.nat(9),
      areSelected: fc.boolean(),
    }),
  },
  { weight: 24, arbitrary: generatedEditStep },
  { weight: 40, arbitrary: generatedKey },
  {
    weight: 12,
    arbitrary: fc.record({
      do: fc.constant("rowsChanged" as const),
      levelPick: fc.nat(9),
      rows: fc.oneof(
        {
          weight: 4,
          arbitrary: fc.record({
            customers: allOrSome(CUSTOMER_KEYS),
            orders: allOrSome(ORDER_KEYS_OF_EVERY_KIND),
            revision: fc.nat(1),
            depths: fc.option(fc.array(fc.nat(2), { minLength: 1, maxLength: 5 }), { nil: undefined }),
          }),
        },
        { weight: 1, arbitrary: fc.constant("fails" as const) },
        { weight: 1, arbitrary: fc.record({ notRows }) },
      ),
    }),
  },
);

/** An editor opens on a customer or on one of A's orders, something is typed, and any step follows, which the parts alone seldom line up. */
const generatedEdit: fc.Arbitrary<readonly GeneratedStep[]> = fc
  .tuple(
    fc.record({
      do: fc.constant("openEdit" as const),
      levelPick: fc.nat(1),
      rowPick: fc.nat(3),
      columnPick: fc.constant<0>(0),
    }),
    generatedReport,
    generatedStep,
  )
  .map(([open, report, next]) => [open, { do: "reportEditValue", isStale: false, report }, next]);

/** A value is typed in a level's entry row, and the edit is committed or cancelled, the cursor leaves the row, or any step follows. */
const generatedDraft: fc.Arbitrary<readonly GeneratedStep[]> = fc
  .tuple(
    fc.nat(3),
    generatedReport,
    fc.oneof(
      fc.constantFrom("ArrowDown", "ArrowUp", "Tab").map((key) => keyCommand(key)),
      generatedStep,
    ),
  )
  .map(([levelPick, report, next]) => [
    { do: "openEditInEntryRow", levelPick },
    { do: "reportEditValue", isStale: false, report },
    next,
  ]);

/** Enough answers, oldest first, to bring every fetch out after a step, those of the lines under the orders they bring too, when rows start expanded too. */
const ANSWER_ALL: readonly GeneratedStep[] = Array.from({ length: 30 }, () => ({
  do: "answer",
  effectPick: 0,
  isFailure: false,
  isLate: false,
}));
/** A's orders are the second open level, after the root: of the levels under a customer, A's come first. */
const ON_ORDER_OF_A = { do: "press", levelPick: 1, rowPick: 0, isDouble: false } as const;
const setDetailsExpandedOnA = (isExpanded: boolean) =>
  ({ do: "setDetailsExpanded", levelPick: 0, rowPick: 0, isExpanded }) as const;

/**
 * The ways an order's lines open other than by expanding the order where it is seen, which the random part alone
 * seldom lines up. They open only when rows start collapsed, and are open already when rows start expanded. A
 * collapses, its order is expanded while it is hidden, and A is expanded again: the lines open then. Then B is
 * expanded and its orders come, and Expand All on the grid expands them where they are seen: their lines open.
 */
const LINES_OPENED_BY_WHAT_SHOWS_OR_EXPANDS_THEIR_ORDER: readonly GeneratedStep[] = [
  ...ANSWER_ALL,
  setDetailsExpandedOnA(false),
  { do: "setDetailsExpanded", levelPick: 1, rowPick: 0, isExpanded: true },
  setDetailsExpandedOnA(true),
  ...ANSWER_ALL,
  { do: "setDetailsExpanded", levelPick: 0, rowPick: 1, isExpanded: true },
  ...ANSWER_ALL,
  { do: "setAllDetailsExpanded", levelPick: 8, areExpanded: true },
  ...ANSWER_ALL,
];

/**
 * Each move of the cursor by what hides or removes its row, which the random part alone seldom lines up. The
 * cursor goes into A's orders and A collapses: it goes to A. It goes back in, and A's orders lose their only
 * order: it goes to their entry row. It goes to a line of A's order, which loses its lines, and lines have no entry
 * row: it goes to the order, their master row. A gets two orders, the cursor goes to the first, and a refresh
 * drops it: it goes to the next. Then A leaves the customers: it goes to the next customer. A comes back, still expanded,
 * with its orders, the cursor goes into them, and Collapse All on the grid puts it on A. Last, Expand All.
 */
const CURSOR_MOVED_BY_WHAT_HIDES_OR_REMOVES_ITS_ROW: readonly GeneratedStep[] = [
  ...ANSWER_ALL,
  ON_ORDER_OF_A,
  setDetailsExpandedOnA(false),
  // A's orders are hidden now: the cursor cannot be put there.
  { do: "moveCursor", levelPick: 1, rowPick: 0, columnPick: 0 },
  setDetailsExpandedOnA(true),
  ...ANSWER_ALL,
  ON_ORDER_OF_A,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: [], revision: 0 } },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  // The levels are the customers, the orders of each of the four, and the lines of A's order.
  { do: "press", levelPick: 5, rowPick: 0, isDouble: false },
  { do: "rowsChanged", levelPick: 5, rows: "noRows" },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 5, rows: { customers: [], orders: [], revision: 0 } },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ORDER_KEYS, revision: 0 } },
  ...ANSWER_ALL,
  ON_ORDER_OF_A,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["8"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: ["B", "C", "D"], orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  ON_ORDER_OF_A,
  { do: "setAllDetailsExpanded", levelPick: 8, areExpanded: false },
  { do: "setAllDetailsExpanded", levelPick: 8, areExpanded: true },
  ...ANSWER_ALL,
];

/**
 * What can happen to a fetch that a promise waits on, which the random part alone seldom lines up. A's orders are
 * fetched for one promise, and A collapses: the fetch stays out. It is asked for again, for a second promise, by a
 * command that only marks it stale, and by a report of changed rows; then all is answered. A second time the answer
 * fails, and A is expanded again.
 */
const PROMISES_KEPT_WHILE_HIDDEN: readonly GeneratedStep[] = [
  { do: "refetchImmediate", levelPick: 1 },
  setDetailsExpandedOnA(false),
  { do: "refetchImmediate", levelPick: 1 },
  { do: "refetchWhenShown", levelPick: 1 },
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 1 } },
  ...ANSWER_ALL,
  { do: "refetchImmediate", levelPick: 1 },
  { do: "answer", effectPick: 0, isFailure: true, isLate: false },
  setDetailsExpandedOnA(true),
  ...ANSWER_ALL,
];

/**
 * A promise asks for levels that were never opened, which the random part alone seldom lines up with what ends them.
 * A is the one customer, collapsed, with no level under it. Its orders are fetched, and it leaves while the fetch is
 * out. It comes back, and its orders are fetched, and then the lines of its order, both while A is collapsed. A is
 * expanded, before those lines come or after. Then A leaves, collapsed, so that all of it closes.
 */
const levelsOpenedByAPromise = (isExpandedFirst: boolean): readonly GeneratedStep[] => [
  { do: "rowsChanged", levelPick: 0, rows: { customers: ["A"], orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "refetchImmediateUnderRow", levelPick: 0, rowPick: 0 },
  { do: "rowsChanged", levelPick: 0, rows: { customers: [], orders: [], revision: 0 } },
  // The root's fetch, the second out after the orders', brings the rows without A.
  { do: "answer", effectPick: 1, isFailure: false, isLate: false },
  { do: "rowsChanged", levelPick: 0, rows: { customers: ["A"], orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "refetchImmediateUnderRow", levelPick: 0, rowPick: 0 },
  ...ANSWER_ALL,
  { do: "refetchImmediateUnderRow", levelPick: 1, rowPick: 0 },
  ...(isExpandedFirst ? [setDetailsExpandedOnA(true), ...ANSWER_ALL] : [...ANSWER_ALL, setDetailsExpandedOnA(true)]),
  setDetailsExpandedOnA(false),
  { do: "rowsChanged", levelPick: 0, rows: { customers: [], orders: [], revision: 0 } },
  ...ANSWER_ALL,
];

const writeOrderOfA = (value: number) =>
  ({ do: "writeCells", levelPick: 1, rowPick: 0, cells: [{ columnPick: 0, value }] }) as const;
const answerOldest = (commitAnswer: CommitAnswer, isFailure = false) =>
  ({ do: "answer", effectPick: 0, isFailure, isLate: false, commitAnswer }) as const;

/**
 * What can become of a write, which the random part alone seldom lines up. Two cells of A's order are written, its
 * orders are fetched before that is saved, and a cell is written again: the save comes, then the rows as they were
 * before it. Then the cell is written and A leaves with the commit out, so that its orders close; the save is refused;
 * and A comes back, with the write on its order. It is written over, and that is saved but the answer lost; written
 * over again, and the call fails; and once more, and that is saved. Then a write is refused, stays while
 * another cell of its row is saved, and is retried and saved.
 * Another is refused, A leaves, and it is retried while its orders are closed: the source has no such row and refuses
 * it again. A comes back, with the write on its order, and it is cancelled. Then a write is refused that was
 * corrected while it was being saved, and only the correction counts. Last, a write is saved but the answer lost,
 * and it is cancelled: only the fetch that an unclear save leads to brings what was saved.
 */
const WRITES_OF_AN_ORDER: readonly GeneratedStep[] = [
  {
    do: "writeCells",
    levelPick: 1,
    rowPick: 0,
    cells: [
      { columnPick: 0, value: 1 },
      { columnPick: 3, value: 2 },
    ],
  },
  { do: "refetchWhenShown", levelPick: 1 },
  writeOrderOfA(3),
  answerOldest("saved"),
  answerOldest("saved"),
  ...ANSWER_ALL,
  writeOrderOfA(4),
  { do: "rowsChanged", levelPick: 0, rows: { customers: ["B", "C", "D"], orders: ["7"], revision: 0 } },
  // The root's fetch, the first out after the commit.
  { do: "answer", effectPick: 1, isFailure: false, isLate: false },
  answerOldest("refused"),
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  writeOrderOfA(5),
  answerOldest("unclearButSaved"),
  ...ANSWER_ALL,
  writeOrderOfA(6),
  answerOldest("saved", true),
  ...ANSWER_ALL,
  writeOrderOfA(1),
  ...ANSWER_ALL,
  writeOrderOfA(2),
  answerOldest("refused"),
  { do: "writeCells", levelPick: 1, rowPick: 0, cells: [{ columnPick: 3, value: 2 }] },
  answerOldest("saved"),
  ...ANSWER_ALL,
  { do: "retryWrite", writePick: 0 },
  answerOldest("saved"),
  ...ANSWER_ALL,
  writeOrderOfA(3),
  answerOldest("refused"),
  { do: "rowsChanged", levelPick: 0, rows: { customers: ["B", "C", "D"], orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "retryWrite", writePick: 0 },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "cancelWrite", writePick: 0 },
  writeOrderOfA(1),
  writeOrderOfA(3),
  answerOldest("refused"),
  ...ANSWER_ALL,
  writeOrderOfA(2),
  answerOldest("unclearButSaved"),
  ...ANSWER_ALL,
  { do: "cancelWrite", writePick: 0 },
  ...ANSWER_ALL,
];

/** Types `value` in the editor of A's order, which opens. */
const typeInOrderOfA = (value: number): readonly GeneratedStep[] => [
  { ...ON_ORDER_OF_A, isDouble: true },
  { do: "reportEditValue", isStale: false, report: { kind: "value", value } },
];

/**
 * Each way the cell of an open edit is taken away, which the random part alone seldom lines up. A value is typed in
 * A's order, and A collapses. It is typed again, and a refresh drops the order; and again, and A leaves with all its
 * orders. Each time the rows then come back, with what was typed on the order.
 */
const EDITS_WHOSE_CELL_IS_TAKEN_AWAY: readonly GeneratedStep[] = [
  ...typeInOrderOfA(4),
  setDetailsExpandedOnA(false),
  ...ANSWER_ALL,
  setDetailsExpandedOnA(true),
  ...ANSWER_ALL,
  ...typeInOrderOfA(5),
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["8"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  ...typeInOrderOfA(6),
  { do: "rowsChanged", levelPick: 0, rows: { customers: ["B", "C", "D"], orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
];

const ADD_ORDER_OF_A = { do: "addDraft", levelPick: 1, value: 3 } as const;
/** Types `value` in the entry row of A's orders. */
const typeInEntryRowOfA = (value: number): readonly GeneratedStep[] => [
  { do: "openEditInEntryRow", levelPick: 1 },
  { do: "reportEditValue", isStale: false, report: { kind: "value", value } },
];
const EDIT_AT_CURSOR = { do: "openEdit", levelPick: 9, rowPick: 0, columnPick: 0 } as const;

/**
 * What can become of a new row and of a removed one, which the random part alone seldom lines up. A new order is typed
 * in the entry row of A's orders and left, the cursor goes back to it, it cannot be edited, and it is saved with the
 * cursor on it. Another is refused, corrected in its cell and retried with the editor open, and that is saved but the
 * answer lost; the fetch that brings has it, and what failed is cancelled. The host adds one, which is submitted,
 * cannot be removed then, and is saved; and one that is removed before it is sent. An order with lines is removed with
 * the cursor on a line, which is refused, retried and saved. Last, the host adds one with nothing typed and one is
 * typed, and A is removed with the editor open: the one is dropped, and the other is sent for a customer that is gone.
 */
const NEW_AND_REMOVED_ORDERS: readonly GeneratedStep[] = [
  ...typeInEntryRowOfA(1),
  keyCommand("ArrowDown"),
  keyCommand("ArrowUp"),
  EDIT_AT_CURSOR,
  answerOldest("saved"),
  ...ANSWER_ALL,
  ...typeInEntryRowOfA(2),
  keyCommand("ArrowDown"),
  answerOldest("refused"),
  keyCommand("ArrowUp"),
  EDIT_AT_CURSOR,
  { do: "reportEditValue", isStale: false, report: { kind: "value", value: 3 } },
  { do: "retryWrite", writePick: 0 },
  answerOldest("unclearButSaved"),
  ...ANSWER_ALL,
  { do: "cancelWrite", writePick: 0 },
  ADD_ORDER_OF_A,
  { do: "submitDraft", levelPick: 1, rowPickAboveEntryRow: 1 },
  { do: "removeRows", levelPick: 1, rowPicks: [3] },
  answerOldest("saved"),
  ADD_ORDER_OF_A,
  { do: "removeRows", levelPick: 1, rowPicks: [4] },
  { do: "press", levelPick: 5, rowPick: 0, isDouble: false },
  { do: "removeRows", levelPick: 1, rowPicks: [0, 0] },
  answerOldest("refused"),
  { do: "retryWrite", writePick: 0 },
  answerOldest("saved"),
  ...ANSWER_ALL,
  { do: "addDraft", levelPick: 1 },
  ...typeInEntryRowOfA(1),
  { do: "removeRows", levelPick: 0, rowPicks: [0] },
  answerOldest("saved"),
  ...ANSWER_ALL,
  { do: "cancelWrite", writePick: 0 },
  { do: "rowsChanged", levelPick: 0, rows: { customers: CUSTOMER_KEYS, orders: ["7"], revision: 0 } },
  ...ANSWER_ALL,
];

/**
 * What the random part starts from: every customer and order expanded, with orders of every kind and their
 * lines, so that a key often leads into a level or out of one.
 */
const EVERY_KIND_OF_ORDER: readonly GeneratedStep[] = [
  {
    do: "rowsChanged",
    levelPick: 0,
    rows: { customers: CUSTOMER_KEYS, orders: ORDER_KEYS_OF_EVERY_KIND, revision: 0 },
  },
  ...ANSWER_ALL,
];

/**
 * A session starts the same way, then goes on as generated. The root's level and rows come, so that rows are
 * there to ask about. Then the level under A opens, is hidden and shown again with its fetch out, and is
 * fetched again in its place, so that one answer is certainly for a fetch that was replaced. Then A leaves the customers while
 * that level's fetch is out, so that the level closes and its answer comes after; and A comes back, so that the
 * level opens again at the same path. Then the root's fetch, the second answer, is delivered again. Then A
 * collapses, and A and B leave while A's orders are hidden, so that every session closes a hidden level: the
 * random part alone almost never does, since it needs a collapse, a leave and the root's answer to line up.
 * Then A comes back, and a promise opens levels under it that were never opened (`levelsOpenedByAPromise`).
 * Then A is expanded again and its orders open. Then lines open under orders that were hidden, or were shown
 * collapsed (`LINES_OPENED_BY_WHAT_SHOWS_OR_EXPANDS_THEIR_ORDER`). Last, the cursor is moved by each thing that
 * hides or removes its row (`CURSOR_MOVED_BY_WHAT_HIDES_OR_REMOVES_ITS_ROW`), promises wait on the fetches of a
 * level that is hidden (`PROMISES_KEPT_WHILE_HIDDEN`), an order is written (`WRITES_OF_AN_ORDER`), its editor is
 * open when it is taken away (`EDITS_WHOSE_CELL_IS_TAKEN_AWAY`), orders are added and removed
 * (`NEW_AND_REMOVED_ORDERS`), and then every level is filled
 * (`EVERY_KIND_OF_ORDER`) and the cursor is put on A, on its cell or on the whole row. After the random part the
 * grid is disposed while a promise waits.
 */
export const generatedSteps: fc.Arbitrary<readonly GeneratedStep[]> = fc
  .tuple(
    fc.constantFrom(null, "refetchWhenShown", "refetchImmediate"),
    fc.boolean(),
    fc.boolean(),
    // Of every length up to 25, not mostly short ones, so that the keys among them go somewhere.
    fc.array(
      fc.oneof(
        { weight: 6, arbitrary: generatedStep.map((step): readonly GeneratedStep[] => [step]) },
        { weight: 1, arbitrary: generatedEdit },
        { weight: 1, arbitrary: generatedDraft },
      ),
      { maxLength: 25, size: "max" },
    ),
  )
  .map(([askedWhenHidden, isExpandedFirst, isCursorOnWholeRow, steps]) => [
    { do: "answer", effectPick: 0, isFailure: false, isLate: false },
    { do: "answer", effectPick: 0, isFailure: false, isLate: false },
    // Row A is the first row of the first open level, the root.
    { do: "setDetailsExpanded", levelPick: 0, rowPick: 0, isExpanded: true },
    { do: "setDetailsExpanded", levelPick: 0, rowPick: 0, isExpanded: false },
    { do: "setDetailsExpanded", levelPick: 0, rowPick: 0, isExpanded: true },
    // When rows start collapsed, A's orders are the second open level.
    { do: "refetchImmediate", levelPick: 1 },
    // The replaced fetch's answer, which must do nothing to the level shown now.
    { do: "answer", effectPick: 0, isFailure: false, isLate: true },
    // A leaves; the root's fetch, the second out after the orders', brings the rows without it.
    { do: "rowsChanged", levelPick: 0, rows: { customers: ["B", "C", "D"], orders: ["7"], revision: 0 } },
    { do: "answer", effectPick: 1, isFailure: false, isLate: false },
    // The closed level's answer, which must do nothing.
    { do: "answer", effectPick: 0, isFailure: false, isLate: true },
    // A comes back, still expanded, and its orders open again and come.
    { do: "rowsChanged", levelPick: 0, rows: { customers: ["A", "B", "C", "D"], orders: ["7"], revision: 0 } },
    { do: "answer", effectPick: 0, isFailure: false, isLate: false },
    { do: "answer", effectPick: 0, isFailure: false, isLate: false },
    // When rows start expanded more fetches are out, and the picks above may close A's orders later: this is their answer then.
    { do: "answer", effectPick: 0, isFailure: false, isLate: true },
    { do: "answerAgain", answerPick: 1 },
    // The first customer collapses, so its orders are hidden with their rows, and perhaps stale or with a fetch out. It leaves
    // while they are hidden, and the answers drain what is out, the root's among them, so that the hidden level closes.
    { do: "setDetailsExpanded", levelPick: 0, rowPick: 0, isExpanded: false },
    ...(askedWhenHidden ? [{ do: askedWhenHidden, levelPick: 1 }] : []),
    { do: "rowsChanged", levelPick: 0, rows: { customers: ["C", "D"], orders: ["7"], revision: 0 } },
    ...ANSWER_ALL,
    ...levelsOpenedByAPromise(isExpandedFirst),
    { do: "rowsChanged", levelPick: 0, rows: { customers: ["A", "B", "C", "D"], orders: ["7"], revision: 0 } },
    // A comes back collapsed, as it left: once the root's rows come, expand it, and its orders open.
    { do: "answer", effectPick: 0, isFailure: false, isLate: false },
    { do: "setDetailsExpanded", levelPick: 0, rowPick: 0, isExpanded: true },
    { do: "answer", effectPick: 0, isFailure: false, isLate: false },
    ...LINES_OPENED_BY_WHAT_SHOWS_OR_EXPANDS_THEIR_ORDER,
    ...CURSOR_MOVED_BY_WHAT_HIDES_OR_REMOVES_ITS_ROW,
    ...PROMISES_KEPT_WHILE_HIDDEN,
    ...WRITES_OF_AN_ORDER,
    ...EDITS_WHOSE_CELL_IS_TAKEN_AWAY,
    ...NEW_AND_REMOVED_ORDERS,
    ...EVERY_KIND_OF_ORDER,
    { do: "moveCursor", levelPick: 0, rowPick: 0, columnPick: isCursorOnWholeRow ? 1 : 0 },
    ...steps.flat(),
    { do: "refetchImmediate", levelPick: 0 },
    { do: "dispose" },
  ]);

/** The steps that change which rows the root shows, or that put the cursor or a new row on it. */
const PAGE_STEPS: ReadonlySet<GeneratedStep["do"]> = new Set([
  "setQuery",
  "setPage",
  "answer",
  "addDraft",
  "writeCells",
  "press",
  "extendRange",
  "setRowsSelected",
  "setAllRowsSelected",
  "moveCursor",
  "openEdit",
  "reportEditValue",
  "commitEdit",
]);

/**
 * Sessions over the root level alone, which start on page 2, the last, of pages of two customers, with the cursor on the
 * blank row, the third row there. In `generatedSteps` the other levels and the long opening leave almost no turn to an
 * earlier page, and no cursor on a new row when one is made.
 */
export const generatedStepsOnPages: fc.Arbitrary<readonly GeneratedStep[]> = fc
  .array(
    generatedStep
      .filter((step) => PAGE_STEPS.has(step.do))
      .map((step) => ("levelPick" in step ? { ...step, levelPick: 0 } : step)),
    { maxLength: 25, size: "max" },
  )
  .map((steps) => [
    { do: "setQuery", levelPick: 0, query: { pageSize: 2 } },
    { do: "setPage", levelPick: 0, number: 2 },
    ...ANSWER_ALL,
    { do: "moveCursor", levelPick: 0, rowPick: 2, columnPick: 0 },
    ...steps,
  ]);

export const generatedDetailsExpandedByDefault: fc.Arbitrary<boolean> = fc.boolean();

/** The orders of a customer that is never listed, so never open. */
const NO_SUCH_LEVEL: LevelPath = LevelPath.child(customersPath, "Z", "orders");
/** A pick of this or more, among 0 to 9, names nothing: a level that is not open, a row that its level does not have. The others name what is there. */
const NONE_FROM = 8;

/** The step that `generated` means in `state`. An answer is told only by its pick: choosing among those that are out is for whoever drives. */
export function stepOf(
  state: GridState,
  generated: Exclude<GeneratedStep, { readonly do: "answerAgain" }>,
): SessionStep {
  const levelPathOf = (pick: number): LevelPath | undefined => {
    const paths = openLevelsInOrder(state);
    return pick >= NONE_FROM ? undefined : paths[pick % paths.length];
  };
  const rowIdsIn = (path: LevelPath | undefined): readonly RowId[] => {
    const listed = path && state.rowsByLevel.get(path)!;
    // Those that a collapsed row hides too, so that they are asked for.
    const rows = listed && ListedRows.listEveryLoadedRow(listed);
    return rows ? ListedRows.between(rows, 0, ListedRows.count(rows)).map((row) => row.id) : [];
  };
  const noRowOf = (path: LevelPath | undefined) => RowId.createForEntity(path ?? NO_SUCH_LEVEL, "Z");
  /** The row a level pick and a row pick name, or a row no level has. */
  const rowIdOf = (levelPick: number, rowPick: number): RowId => {
    const open = levelPathOf(levelPick);
    const rowIds = rowIdsIn(open);
    return (rowPick < NONE_FROM ? rowIds[rowPick % rowIds.length] : undefined) ?? noRowOf(open);
  };
  /** The row that is `rowPick` above the entry row of its level, or above the last row of a level that has none. */
  const rowIdAboveEntryRow = (levelPick: number, rowPick: number): RowId => {
    const open = levelPathOf(levelPick);
    const rowIds = rowIdsIn(open);
    const entryRowKey = open ? ListedRows.entryRowKey(state.rowsByLevel.get(open)!) : null;
    const entryRow = rowIds.findIndex((rowId) => RowId.rowKey(rowId) === entryRowKey);
    return rowIds[(entryRow < 0 ? rowIds.length - 1 : entryRow) - rowPick] ?? noRowOf(open);
  };
  const colIdOf = (rowId: RowId, edge: "first" | "last") =>
    structure.levels[LevelPath.levelName(RowId.levelPath(rowId))].columns.at(edge === "first" ? 0 : -1)!.id;
  switch (generated.do) {
    case "pressKey":
      return { kind: "command", command: generated };
    case "dispose":
      return { kind: "command", command: { do: "dispose" } };
    case "refetchWhenShown":
    case "refetchImmediate":
      return {
        kind: "command",
        command: { do: generated.do, path: levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL },
      };
    case "setQuery": {
      const path = levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL;
      return { kind: "command", command: { do: "setQuery", path, query: generated.query } };
    }
    case "setPage": {
      const path = levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL;
      return { kind: "command", command: { do: "setPage", path, page: { number: generated.number } } };
    }
    case "refetchImmediateUnderRow": {
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      const above = RowId.levelPath(rowId);
      // The lines have no level under them: theirs is one the schema does not have.
      const childLevelName = structure.levels[LevelPath.levelName(above)].childLevels[0] ?? "lines";
      return {
        kind: "command",
        command: { do: "refetchImmediate", path: LevelPath.child(above, RowId.rowKey(rowId), childLevelName) },
      };
    }
    case "focusRow": {
      const ordersPath = LevelPath.child(customersPath, generated.customerKey, "orders");
      const rowId =
        generated.lineKey === null
          ? RowId.createForEntity(ordersPath, generated.orderKey)
          : RowId.createForEntity(LevelPath.child(ordersPath, generated.orderKey, "lines"), generated.lineKey);
      return { kind: "command", command: { do: "focusRow", rowId } };
    }
    case "cancelFocusRow":
      return { kind: "command", command: { do: "cancelFocusRow" } };
    case "setAllDetailsExpanded": {
      const path = generated.levelPick === NONE_FROM ? null : (levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL);
      return { kind: "command", command: { do: "setAllDetailsExpanded", path, areExpanded: generated.areExpanded } };
    }
    case "setAllRowsExpanded": {
      const path = generated.levelPick === NONE_FROM ? null : (levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL);
      return { kind: "command", command: { do: "setAllRowsExpanded", path, areExpanded: generated.areExpanded } };
    }
    case "setRowExpanded": {
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      return { kind: "command", command: { do: "setRowExpanded", rowId, isExpanded: generated.isExpanded } };
    }
    case "setDetailsExpanded": {
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      return {
        kind: "command",
        command: { do: "setDetailsExpanded", rowId, isExpanded: generated.isExpanded },
      };
    }
    case "moveCursor": {
      if (generated.levelPick === 9 && generated.rowPick === 9)
        return { kind: "command", command: { do: "moveCursor", to: null } };
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      const colId = [colIdOf(rowId, "first"), undefined, "nowhere", colIdOf(rowId, "last")][generated.columnPick];
      const to = colId === undefined ? { rowId } : { rowId, colId };
      return { kind: "command", command: { do: "moveCursor", to } };
    }
    case "writeCells": {
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      const colIds = { 0: colIdOf(rowId, "first"), 2: "nowhere", 3: colIdOf(rowId, "last") };
      const cells = generated.cells.map(({ columnPick, value }) => ({
        rowKey: RowId.rowKey(rowId),
        colId: colIds[columnPick],
        value,
      }));
      return { kind: "command", command: { do: "writeCells", path: RowId.levelPath(rowId), cells } };
    }
    case "addDraft": {
      const path = levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL;
      const [first] = structure.levels[LevelPath.levelName(path)].columns;
      const values = { [first.id]: generated.value, ofNoColumn: path };
      return {
        kind: "command",
        command: { do: "addDraft", path, ...(generated.value !== undefined && { values }) },
      };
    }
    case "submitDraft": {
      const rowId = rowIdAboveEntryRow(generated.levelPick, generated.rowPickAboveEntryRow);
      return {
        kind: "command",
        command: { do: "submitDraft", path: RowId.levelPath(rowId), rowKey: RowId.rowKey(rowId) },
      };
    }
    case "removeRows": {
      const rowKeys = generated.rowPicks.map((rowPick) => RowId.rowKey(rowIdOf(generated.levelPick, rowPick)));
      return {
        kind: "command",
        command: { do: "removeRows", path: levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL, rowKeys },
      };
    }
    case "openEditInEntryRow": {
      const rowId = rowIdAboveEntryRow(generated.levelPick, 0);
      return {
        kind: "command",
        command: { do: "openEdit", at: { rowId, colId: colIdOf(rowId, "first") }, start: { kind: "enter" } },
      };
    }
    case "retryWrite":
    case "cancelWrite": {
      const writes = writesNotSaved(state);
      const { path, writeId } = (generated.writePick < NONE_FROM
        ? writes[generated.writePick % writes.length]
        : undefined) ?? { path: customersPath, writeId: -1 };
      return { kind: "command", command: { do: generated.do, path, writeId } };
    }
    case "press": {
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      return {
        kind: "command",
        command: { do: "press", rowId, colId: colIdOf(rowId, "first"), isDouble: generated.isDouble },
      };
    }
    case "extendRange": {
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      return { kind: "command", command: { do: "extendRange", rowId, colId: colIdOf(rowId, "first") } };
    }
    case "setRowsSelected": {
      const rowIds = [rowIdOf(generated.levelPick, generated.rowPick)];
      return { kind: "command", command: { do: "setRowsSelected", rowIds, areSelected: generated.areSelected } };
    }
    case "setAllRowsSelected": {
      if (generated.levelPick === NONE_FROM)
        return { kind: "command", command: { do: "setAllRowsSelected", path: null, areSelected: false } };
      const path = levelPathOf(generated.levelPick) ?? NO_SUCH_LEVEL;
      return { kind: "command", command: { do: "setAllRowsSelected", path, areSelected: generated.areSelected } };
    }
    case "openEdit": {
      const start = { kind: "enter" } as const;
      if (generated.levelPick === 9) return { kind: "command", command: { do: "openEdit", start } };
      const rowId = rowIdOf(generated.levelPick, generated.rowPick);
      const colId = { 0: colIdOf(rowId, "first"), 2: "nowhere", 3: colIdOf(rowId, "last") }[generated.columnPick];
      return { kind: "command", command: { do: "openEdit", at: { rowId, colId }, start } };
    }
    case "reportEditValue":
      return {
        kind: "command",
        command: { do: "reportEditValue", editId: editIdOf(state, generated.isStale), report: generated.report },
      };
    case "commitEdit": {
      const { value, then } = generated;
      return {
        kind: "command",
        command: { do: "commitEdit", editId: editIdOf(state, generated.isStale), value, then },
      };
    }
    case "cancelEdit":
      return { kind: "command", command: { do: "cancelEdit", editId: editIdOf(state, generated.isStale) } };
    case "answer":
      return {
        kind: "answer",
        isFailure: generated.isFailure,
        effectIndex: generated.effectPick,
        commitAnswer: generated.commitAnswer,
      };
    case "rowsChanged": {
      const path = levelPathOf(generated.levelPick) ?? customersPath;
      const { rows } = generated;
      const nodes =
        rows === "fails"
          ? rows
          : rows === "noRows"
            ? []
            : "notRows" in rows
              ? (rows.notRows as readonly RowNode[])
              : nodesOfLevel(path, rows);
      return { kind: "rowsChanged", path, nodes };
    }
  }
}

/** The id of the open edit, or of the newest there was. With `isStale`, that of the edit before. */
function editIdOf(state: GridState, isStale: boolean): number {
  const newest = Cursor.editOf(state.cursor)?.opened.editId ?? state.nextEditId - 1;
  return isStale ? newest - 1 : newest;
}

/** The writes that failed, then those of the open levels that are being saved or wait to be. */
function writesNotSaved(state: GridState): readonly { readonly path: LevelPath; readonly writeId: number }[] {
  const failed = DataSync.failedWrites(state.sync).map(({ path, id }) => ({ path, writeId: id }));
  const saving = openLevelsInOrder(state).flatMap((path) => {
    const { cells, removes, drafts } = DataSync.pendingAt(state.sync, path);
    const pending = [...[...cells.values()].flatMap((ofRow) => [...ofRow.values()]), ...removes.values(), ...drafts];
    return pending.flatMap(({ state, writeId }) =>
      state.status === "saving" && writeId !== null ? [{ path, writeId }] : [],
    );
  });
  return [...failed, ...saving];
}

/** The rows that `rows` gives the level at `path`, each with those of the levels below it. */
function nodesOfLevel(
  path: LevelPath,
  rows: Extract<GeneratedRows, { readonly customers: unknown }>,
): readonly RowNode[] {
  const { depths } = rows;
  switch (LevelPath.levelName(path)) {
    case "customers":
      return atDepths(
        rows.customers.map((key) => customer(key, rows.orders, rows.revision)),
        depths,
      ).map((node) => ({
        ...node,
        childLevels: { orders: atDepths(node.childLevels!.orders as readonly RowNode[], depths) },
      }));
    case "orders":
      return atDepths(
        rows.orders.map((key) => order(key, rows.revision)),
        depths,
      );
    default:
      return atDepths(linesOfAnOrder(rows.revision), depths);
  }
}

function atDepths(nodes: readonly RowNode[], depths: readonly number[] | undefined): readonly RowNode[] {
  return depths ? nodes.map((node, index) => ({ ...node, depth: depths[index % depths.length] })) : nodes;
}

/**
 * The open levels, the root first and then by depth and path, so that a pick
 * names the same level whatever order the open levels keep them in.
 */
function openLevelsInOrder(state: GridState): readonly LevelPath[] {
  const keyOf = (path: LevelPath) =>
    `${String(LevelPath.edges(path).length).padStart(3, "0")} ${LevelPath.serialize(path)}`;
  return [...OpenLevels.paths(state.openLevels)].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}
