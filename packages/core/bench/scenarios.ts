import {
  createInMemoryDataSource,
  cutPage,
  layOutByGroups,
  type DataSource,
  type FetchAnswer,
} from "../src/core/data-source";
import { parseNumber } from "../src/column-preset/parse";
import { rowsOfText } from "../src/core/copy";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import {
  LevelPath,
  RowId,
  type CommitResult,
  type OutsideRowsChange,
  type Query,
  type RowNode,
} from "../src/core/shared";
import { createGridState, transition, type GridInput, type GridState } from "../src/core/transition";
import { placePaste } from "../src/react/clipboard";
import type { ColumnSchema, GridSchema } from "../src/react/schema";
import { topics, type Topic } from "../src/selectors";
import { createGridRuntime, type GridRuntime } from "../src/shell";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";

// The benchmark scenarios of section 17 of the proposal, and what `pnpm bench`
// printed before them. Run `pnpm bench` from the repository root; `pnpm bench --json`
// prints the same figures as JSON, so an arc's base and head can be run one after the other and compared.
// A time is never a failing check: nothing here asserts on one.
// Only "A scroll" subscribes to topics in its time. No other figure has a listener's work in it.
//
// Sizes, each lowered by an environment variable for a quick run:
const ROW_COUNT = parseSize("BENCH_ROWS", 100_000);
const DETAIL_LEVEL_COUNT = parseSize("BENCH_DETAIL_LEVELS", 1_000);
const ORDER_COUNT = parseSize("BENCH_ORDERS", 10_000);
const LINE_COUNT = parseSize("BENCH_LINES", 10);
const RUN_COUNT = parseSize("BENCH_RUNS", 15);
const IS_JSON_OUTPUT = process.argv.includes("--json");
/** Runs only the scenarios whose name has this text, and no heap case: `BENCH_ONLY=cursor pnpm bench`. */
const ONLY = process.env.BENCH_ONLY;

/** The size the environment gives under `name`, or `defaultSize` without one. Throws for what is not a whole number of 1 or more. */
function parseSize(name: string, defaultSize: number): number {
  const text = process.env[name];
  if (text === undefined) return defaultSize;
  const size = Number(text);
  if (!Number.isInteger(size) || size < 1)
    throw new Error(`${name}: expected a whole number of 1 or more, got "${text}"`);
  return size;
}

const formatCount = (size: number) => size.toLocaleString("en-US");

// ============================================================================
// Types
// ============================================================================

/** What one run needs, made outside the time, and `run`, the step that is timed. */
type Prepared = { readonly run: () => void | Promise<void>; readonly dispose: () => void };

/** One row of the table. `prepare` makes a grid of its own for each run. */
type Case = { readonly label: string } &
  /** `count` gives a figure that is not a time, printed after the time. */
  (
    | { readonly status: "measured"; readonly prepare: () => Prepared; readonly count?: () => string }
    /** `part` says what of the scenario is measured, and what is not yet. */
    | { readonly status: "partial"; readonly part: string; readonly prepare: () => Prepared }
    /** No figure yet: `arc` is the arc that makes the case possible. */
    | { readonly status: "waits"; readonly arc: number }
  );

type Scenario = {
  /** In the proposal's words. */
  readonly name: string;
  readonly cases: readonly Case[];
};

type Figure = {
  readonly scenario: string;
  readonly case: Case;
  readonly medianMilliseconds: number | null;
  readonly counted?: string;
};

// ============================================================================
// Rows and data sources
// ============================================================================

const flatSchema = {
  rootLevelName: "rows",
  levels: { rows: { columns: [{ id: "total" }, { id: "name" }], childLevels: [] } },
};
const scrambled = (index: number) => (Math.imul(index + 1, 2654435761) >>> 0) % 1_000_003;
const flatRow = (index: number): RowNode => ({
  rowKey: `r${index}`,
  levelName: "rows",
  values: { total: scrambled(index), name: `Customer ${index}` },
});
/** Data sync after a paste into both cells of `cellCount` / 2 rows, none of them saved. */
function createPaste(cellCount: number): { readonly path: LevelPath; readonly sync: DataSync } {
  const path = LevelPath.root("rows");
  const edits = createFlatRows(cellCount / 2).flatMap(({ rowKey, values: row }) =>
    ["total", "name"].map((colId) => ({ rowKey, colId, value: row[colId], rowValues: row })),
  );
  const opened = DataSync.open(DataSync.create(), path).sync;
  return { path, sync: DataSync.writeCells(opened, path, edits).sync };
}
const createFlatRows = (rowCount = ROW_COUNT): RowNode[] =>
  Array.from({ length: rowCount }, (_, index) => flatRow(index));

const ordersSchema = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const createOrders = (orderCount: number, lineCount = LINE_COUNT): RowNode[] =>
  Array.from({ length: orderCount }, (_, order) => ({
    rowKey: `o${order}`,
    levelName: "orders",
    values: { customer: `Customer ${order}` },
    childLevels: {
      lines: Array.from({ length: lineCount }, (_, line) => ({
        rowKey: `l${line}`,
        levelName: "lines",
        values: { sku: `SKU-${line}` },
      })),
    },
  }));

/**
 * A data source of the flat rows that names no change: it answers with the nodes it
 * was last given, compares nothing, and reports only that the level changed, "all" of it.
 * The in-memory source is the other kind: it compares what it is given and names the change.
 */
function createSourceNamingNoChange(nodes: FetchAnswer["nodes"]) {
  let answer = nodes;
  const listeners = new Set<(change: OutsideRowsChange) => void>();
  return {
    fetch: () => ({ nodes: answer }),
    subscribeRowsChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Puts `nodes` in place of what it answers with, and reports. */
    replaceNodes(nodes: FetchAnswer["nodes"]): void {
      answer = nodes;
      for (const listener of [...listeners])
        listener({ path: LevelPath.root(flatSchema.rootLevelName), changedUnderRowKeys: "all" });
    },
  } satisfies DataSource & { replaceNodes(nodes: FetchAnswer["nodes"]): void };
}

// ============================================================================
// Writes
// ============================================================================

/** The size that costs are judged at. */
const LARGE_ROW_COUNT = 1_000_000;
const UNSAVED_WRITE_COUNT = 5_000;
const flatPath = LevelPath.root(flatSchema.rootLevelName);

/** The grid's state with `rowCount` flat rows loaded, which can be written. */
function createLoadedState(rowCount: number, nodes = createFlatRows(rowCount)): GridState {
  const state = createGridState(flatSchema, false, { writableLevelNames: [flatSchema.rootLevelName] });
  return transition(state, {
    kind: "result",
    ticket: ticketOf(state, "fetch"),
    result: { kind: "rowsFetched", nodes },
  }).state;
}

function ticketOf(state: GridState, kind: "fetch" | "commit"): string {
  let found: string | undefined;
  state.effects.forEach((effect, ticket) => void (effect.kind === kind && (found = ticket)));
  if (found === undefined) throw new Error(`no ${kind} is out`);
  return found;
}

type CellsToWrite = Parameters<GridRuntime["writeCells"]>[1];

const createWriteCellsInput = (cells: CellsToWrite): GridInput => ({
  kind: "command",
  command: { do: "writeCells", path: flatPath, cells },
});
const createTotalCellWrite = (row: number): CellsToWrite => [{ rowKey: `r${row}`, colId: "total", value: -1 }];
/** Both cells of the first rows. */
const UNSAVED_CELLS: CellsToWrite = Array.from({ length: UNSAVED_WRITE_COUNT }, (_, index) => ({
  rowKey: `r${index >> 1}`,
  colId: index % 2 === 0 ? "total" : "name",
  value: -1,
}));

/** `state` after the commit that is out was saved. */
const answerSavedCommit = (state: GridState): GridState =>
  transition(state, {
    kind: "result",
    ticket: ticketOf(state, "commit"),
    result: {
      kind: "commitAnswered",
      results: DataSync.commitOut(state.sync)!.operations.map(() => ({ kind: "saved" })),
    },
  }).state;

const writeAndSaveFirstCell = (state: GridState): GridState =>
  answerSavedCommit(transition(state, createWriteCellsInput(createTotalCellWrite(1))).state);

/** `state` with both cells of the first rows written, one commit of them all out. */
const writeUnsavedCells = (state: GridState): GridState =>
  transition(state, createWriteCellsInput(UNSAVED_CELLS)).state;

/** One cell in the middle of the level is written, and the commit that is then out is saved. */
function prepareCellWrite(state: GridState): Prepared {
  const middle = ListedRows.count(state.rowsByLevel.get(flatPath)!) >> 1;
  return {
    run: () => void answerSavedCommit(transition(state, createWriteCellsInput(createTotalCellWrite(middle))).state),
    dispose: () => {},
  };
}

// ============================================================================
// New rows and removes
// ============================================================================

const newOrdersSchema = {
  ...ordersSchema,
  levels: { ...ordersSchema.levels, orders: { ...ordersSchema.levels.orders, options: { canCreateDrafts: true } } },
};
const ordersPath = LevelPath.root(ordersSchema.rootLevelName);

const send = (state: GridState, command: Extract<GridInput, { kind: "command" }>["command"]) => {
  const { state: after, reply } = transition(state, { kind: "command", command });
  if (!reply.ok) throw new Error(`${command.do}: refused, ${reply.refusal.why}`);
  return { state: after, reply };
};
const answerCommit = (state: GridState, result: CommitResult): GridState =>
  transition(state, {
    kind: "result",
    ticket: ticketOf(state, "commit"),
    result: { kind: "commitAnswered", results: [result] },
  }).state;

const addOrder = (state: GridState) => {
  const { state: added, reply } = send(state, { do: "addDraft", path: ordersPath, values: { customer: "New" } });
  return { state: added, rowKey: RowId.rowKey(reply.rowId!) };
};
const addAndSendOrder = (state: GridState): GridState => {
  const { state: added, rowKey } = addOrder(state);
  return send(added, { do: "submitDraft", path: ordersPath, rowKey }).state;
};
const saveSentOrder = (state: GridState, rowKey: string): GridState =>
  answerCommit(state, {
    kind: "saved",
    value: { node: { rowKey, levelName: "orders", values: { customer: "New" } } },
  });
/** An order near the top, so that nearly every row moves up when it goes. Its lines are open. */
const REMOVED_KEY = "o1";
const sendRemove = (state: GridState, rowKey: string): GridState =>
  send(state, { do: "removeRows", path: ordersPath, rowKeys: [rowKey] }).state;

/**
 * The state with `orderCount` orders loaded, of which up to `DETAIL_LEVEL_COUNT` have
 * their lines open, `REMOVED_KEY` among them. A new row was saved and
 * another row removed before, as by a user who has worked for a while.
 */
function createStateOfOrders(orderCount: number): GridState {
  const created = createGridState(newOrdersSchema, false, { writableLevelNames: ["orders"] });
  let state = transition(created, {
    kind: "result",
    ticket: ticketOf(created, "fetch"),
    result: { kind: "rowsFetched", nodes: createOrders(orderCount, 0) },
  }).state;
  for (let index = 1; index <= Math.min(DETAIL_LEVEL_COUNT, orderCount - 1); index++) {
    const rowId = RowId.createForEntity(ordersPath, `o${index}`);
    state = send(state, { do: "setDetailsExpanded", rowId, isExpanded: true }).state;
  }
  state = saveSentOrder(addAndSendOrder(state), "saved-before");
  return answerCommit(sendRemove(state, "o0"), { kind: "saved" });
}

/** What the user or the data source does for one row, one after another. */
const ROW_STEPS: readonly {
  readonly label: string;
  readonly stateBefore: (state: GridState) => GridState;
  readonly step: (state: GridState) => GridState;
}[] = [
  { label: "a new row added", stateBefore: (state) => state, step: (state) => addOrder(state).state },
  {
    label: "the new row sent",
    stateBefore: (state) => addOrder(state).state,
    step(state) {
      const [draft] = DataSync.pendingAt(state.sync, ordersPath).drafts;
      return send(state, { do: "submitDraft", path: ordersPath, rowKey: draft!.rowKey }).state;
    },
  },
  {
    label: "the new row answered saved",
    stateBefore: addAndSendOrder,
    step: (state) => saveSentOrder(state, "saved-now"),
  },
  { label: "a remove sent", stateBefore: (state) => state, step: (state) => sendRemove(state, REMOVED_KEY) },
  {
    label: "the remove answered saved, and the row's lines closed",
    stateBefore: (state) => sendRemove(state, REMOVED_KEY),
    step: (state) => answerCommit(state, { kind: "saved" }),
  },
];

/** A grid over an in-memory source, whose saves are answered at once and followed by a fetch. */
const createRuntimeOfNewOrders = (orderCount: number): GridRuntime =>
  createGridRuntime({
    schema: newOrdersSchema,
    dataSource: createInMemoryDataSource(createOrders(orderCount, 0)),
    areDetailsExpandedByDefault: false,
  });

/** Throws unless `runtime` lists `rowCount` saved orders above its blank row, so that no figure is of a step that did nothing. */
function expectRowCount(runtime: GridRuntime, rowCount: number): void {
  const listed = ListedRows.count(runtime.read(topics.rowSequence(ordersPath))!) - 1;
  if (listed !== rowCount) throw new Error(`expected ${rowCount} orders, got ${listed}`);
}

// ============================================================================
// Trees
// ============================================================================

/** Every tenth row is a parent, and the nine after it are under it. */
const ROWS_PER_PARENT = 10;
const atTreeDepth = (node: RowNode, index: number): RowNode => ({
  ...node,
  depth: index % ROWS_PER_PARENT === 0 ? 0 : 1,
});

/** The tree of `rowCount` rows, loaded, with every row expanded and no detail levels. */
const createTreeState = (rowCount: number): GridState =>
  createLoadedState(rowCount, createFlatRows(rowCount).map(atTreeDepth));

/** The same tree of orders, with the one line of each order open and loaded. */
function createTreeStateWithLinesOpen(orderCount: number): GridState {
  let state = createGridState(ordersSchema, true, { writableLevelNames: [] });
  state = transition(state, {
    kind: "result",
    ticket: ticketOf(state, "fetch"),
    result: { kind: "rowsFetched", nodes: createOrders(orderCount, 0).map(atTreeDepth) },
  }).state;
  const tickets: string[] = [];
  state.effects.forEach((effect, ticket) => void (effect.kind === "fetch" && tickets.push(ticket)));
  if (tickets.length !== orderCount) throw new Error(`expected ${orderCount} levels of lines, got ${tickets.length}`);
  const nodes: readonly RowNode[] = [{ rowKey: "l0", levelName: "lines", values: { sku: "SKU-0" } }];
  for (const ticket of tickets)
    state = transition(state, { kind: "result", ticket, result: { kind: "rowsFetched", nodes } }).state;
  return state;
}

/** Sets one parent of the root level: the one in the middle of `rowCount` rows, or the one right after it. */
function setParentExpanded(
  state: GridState,
  rowCount: number,
  isExpanded: boolean,
  which: "middle" | "next",
): GridState {
  const path = state.rowsByLevel.has(flatPath) ? flatPath : ordersPath;
  const parent = Math.floor(rowCount / 2 / ROWS_PER_PARENT) + (which === "middle" ? 0 : 1);
  const rowKey = `${path === ordersPath ? "o" : "r"}${parent * ROWS_PER_PARENT}`;
  return send(state, { do: "setRowExpanded", rowId: RowId.createForEntity(path, rowKey), isExpanded }).state;
}

/** `create`'s state, made when first asked for: every run starts from the same one. */
function createdOnce(create: () => GridState): () => GridState {
  let state: GridState | undefined;
  return () => (state ??= create());
}

/** One parent in the middle of the tree collapsed, and then expanded again while the next one stays collapsed. With nothing collapsed there is no pass to time. */
function treeToggleCases(rowCount: number, linesLabelSuffix: string, create: () => GridState): readonly Case[] {
  const nothingCollapsed = createdOnce(create);
  const twoCollapsed = createdOnce(() =>
    setParentExpanded(setParentExpanded(nothingCollapsed(), rowCount, false, "middle"), rowCount, false, "next"),
  );
  return [
    { isExpanded: false, stateBefore: nothingCollapsed, step: "one row collapsed" },
    { isExpanded: true, stateBefore: twoCollapsed, step: "one row expanded, another left collapsed" },
  ].map(({ isExpanded, stateBefore, step }) => ({
    label: `of ${formatCount(rowCount)} rows, as a tree${linesLabelSuffix}: ${step}`,
    status: "measured",
    prepare: () => {
      const state = stateBefore();
      return { run: () => void setParentExpanded(state, rowCount, isExpanded, "middle"), dispose: () => {} };
    },
  }));
}

/** A write to one cell, sent and saved: which rows are listed is not found again, collapsed or not. */
function treeWriteCases(rowCount: number): readonly Case[] {
  const nothingCollapsed = createdOnce(() => writeAndSaveFirstCell(createTreeState(rowCount)));
  const oneCollapsed = createdOnce(() => setParentExpanded(nothingCollapsed(), rowCount, false, "middle"));
  return [
    { stateBefore: nothingCollapsed, collapsed: "nothing collapsed" },
    { stateBefore: oneCollapsed, collapsed: "one row collapsed" },
  ].map(({ stateBefore, collapsed }) => ({
    label: `of ${formatCount(rowCount)} rows, as a tree with ${collapsed}: a cell written and saved`,
    status: "measured",
    prepare: () => prepareCellWrite(stateBefore()),
  }));
}

// ============================================================================
// Keys
// ============================================================================

/** How many times a key is pressed in one run. */
const PRESS_COUNT = 1_000;
const ROWS_PER_PAGE = 40;
/** How many rows that cannot hold a row cursor lie in one run of them. */
const SUMMARY_ROW_COUNT = 10_000;

const pressKey = (
  runtime: GridRuntime,
  key: string,
  hasControl = false,
  pressedOn: "cursor" | "editor" = "cursor",
): void =>
  void runtime.dispatch({
    do: "pressKey",
    key,
    pressedOn,
    hasShift: false,
    hasControl,
    hasAlt: false,
    hasMeta: false,
    pageRowCount: ROWS_PER_PAGE,
  });

/**
 * A run of `press` on `runtime`, for each index up to `presses`. A renderer reads each list's
 * rows by id as it mounts them, which builds the list's index of its keys, once. So the first
 * row of each level in `paths` is read by id here, outside the time.
 */
function pressing(
  runtime: GridRuntime,
  paths: readonly LevelPath[],
  press: (index: number) => void,
  presses = PRESS_COUNT,
): Prepared {
  for (const path of paths) {
    const [first] = ListedRows.referencesBetween(runtime.read(topics.rowSequence(path))!, 0, 1);
    runtime.read(topics.row(first!.id));
  }
  return {
    run() {
      for (let index = 0; index < presses; index++) press(index);
    },
    dispose: () => runtime.dispose(),
  };
}

/** Down held over `rowCount` flat rows, from the top. */
function prepareHeldOverFlatRows(rowCount: number): Prepared {
  const runtime = createGridRuntime({
    schema: flatSchema,
    dataSource: createInMemoryDataSource(createFlatRows(rowCount)),
    areDetailsExpandedByDefault: false,
  });
  const path = LevelPath.root(flatSchema.rootLevelName);
  runtime.dispatch({ do: "press", rowId: RowId.createForEntity(path, "r0"), colId: "total", isDouble: false });
  return pressing(runtime, [path], () => pressKey(runtime, "ArrowDown"));
}

/** `ROW_COUNT` orders of three lines each, every tenth expanded, with the cursor on the first. */
function createOrdersEveryTenthExpanded(): GridRuntime {
  const orders = createOrders(ROW_COUNT, 3);
  const runtime = createGridRuntime({
    schema: ordersSchema,
    dataSource: createInMemoryDataSource(orders),
    areDetailsExpandedByDefault: false,
  });
  const path = LevelPath.root(ordersSchema.rootLevelName);
  runtime.batch(() => {
    for (let order = 0; order < ROW_COUNT; order += 10)
      runtime.dispatch({ do: "setDetailsExpanded", rowId: RowId.createForEntity(path, `o${order}`), isExpanded: true });
  });
  runtime.dispatch({ do: "press", rowId: RowId.createForEntity(path, "o0"), colId: "customer", isDouble: false });
  return runtime;
}

/** How many listeners a press of a held Down calls, with one on each topic that a renderer of the rows it passes would watch. */
function countTopicsWoken(): string {
  const runtime = createOrdersEveryTenthExpanded();
  const root = LevelPath.root(ordersSchema.rootLevelName);
  let wokenCount = 0;
  const watch = (topic: Topic<unknown>) => void runtime.subscribe(topic, () => void wokenCount++);
  const watchLevel = (path: LevelPath, colId: string) => {
    watch(topics.level(path));
    watch(topics.rowSequence(path));
    for (const { id } of ListedRows.referencesBetween(runtime.read(topics.rowSequence(path))!, 0, PRESS_COUNT)) {
      watch(topics.row(id));
      watch(topics.cell(id, colId));
      for (const lines of runtime.read(topics.row(id))!.detailPaths) watchLevel(lines, "sku");
    }
  };
  watch(topics.grid());
  watch(topics.cursor());
  watchLevel(root, "customer");
  for (let index = 0; index < PRESS_COUNT; index++) pressKey(runtime, "ArrowDown");
  const counted = `${(wokenCount / PRESS_COUNT).toFixed(2)} topics woken a press`;
  runtime.dispose();
  return counted;
}

const deepSchema = {
  rootLevelName: "customers",
  levels: {
    customers: { columns: [{ id: "name" }], childLevels: ["orders"] },
    orders: { columns: [{ id: "number" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};

/** Three levels of `ROW_COUNT` rows each, one under the last row of the other, both of those expanded. */
function prepareGridEnds(): Prepared {
  const createLevel = (levelName: string, below?: RowNode["childLevels"]): RowNode[] =>
    Array.from({ length: ROW_COUNT }, (_, index) => ({
      rowKey: `${index}`,
      levelName,
      values: {},
      ...(index === ROW_COUNT - 1 && below && { childLevels: below }),
    }));
  const customers = createLevel("customers", { orders: createLevel("orders", { lines: createLevel("lines") }) });
  const runtime = createGridRuntime({
    schema: deepSchema,
    dataSource: createInMemoryDataSource(customers),
    areDetailsExpandedByDefault: false,
  });
  const lastKey = `${ROW_COUNT - 1}`;
  const root = LevelPath.root(deepSchema.rootLevelName);
  const orders = LevelPath.child(root, lastKey, "orders");
  for (const path of [root, orders])
    runtime.dispatch({ do: "setDetailsExpanded", rowId: RowId.createForEntity(path, lastKey), isExpanded: true });
  runtime.dispatch({ do: "press", rowId: RowId.createForEntity(root, "0"), colId: "name", isDouble: false });
  return pressing(runtime, [root, orders, LevelPath.child(orders, lastKey, "lines")], (index) =>
    pressKey(runtime, index % 2 === 0 ? "End" : "Home", true),
  );
}

/** A cursor on a whole row, above a run of summary rows, which it passes over. */
function prepareDownOverSummaryRows(): Prepared {
  const rows = createFlatRows().map((row, index): RowNode =>
    index > 0 && index <= SUMMARY_ROW_COUNT ? { ...row, kind: "summary" } : row,
  );
  const runtime = createGridRuntime({
    schema: flatSchema,
    dataSource: createInMemoryDataSource(rows),
    areDetailsExpandedByDefault: false,
  });
  const path = LevelPath.root(flatSchema.rootLevelName);
  runtime.dispatch({ do: "moveCursor", to: { rowId: RowId.createForEntity(path, "r0") } });
  return pressing(runtime, [path], () => pressKey(runtime, "ArrowDown"), 1);
}

function preparePageDown(): Prepared {
  const runtime = createOrdersEveryTenthExpanded();
  return pressing(runtime, [LevelPath.root(ordersSchema.rootLevelName)], () => pressKey(runtime, "PageDown"));
}

// ============================================================================
// Queries and pages
// ============================================================================

const BY_TOTAL: Query = { sort: [{ colId: "total", direction: "ascending" }] };
const PAGE_SIZE = 100;

const createSortableSource = (rowCount: number) =>
  createInMemoryDataSource(createFlatRows(rowCount), {
    columns: { rows: [{ id: "total", compare: (a, b) => (a as number) - (b as number) }] },
  });

/** Throws unless the first rows of `runtime` ascend by total, so that no figure is of a sort that was not made. */
function expectSortedByTotal(runtime: GridRuntime): void {
  const totals = ListedRows.between(runtime.read(topics.listedRows(flatPath))!, 0, PAGE_SIZE).map(
    ({ values }) => values.total as number,
  );
  if (totals.some((total, index) => index > 0 && total < totals[index - 1]!))
    throw new Error("the rows are not sorted");
}

/** The in-memory source answers inside the call, so the rows are in when `setQuery` returns, and its promise is not awaited. */
function prepareSort(rowCount: number): Prepared {
  const runtime = createGridRuntime({ schema: flatSchema, dataSource: createSortableSource(rowCount) });
  return {
    run: () => void runtime.setQuery(flatPath, BY_TOTAL),
    dispose() {
      expectSortedByTotal(runtime);
      runtime.dispose();
    },
  };
}

function preparePageTurn(): Prepared {
  const source = createInMemoryDataSource(createFlatRows());
  const runtime = createGridRuntime({
    schema: flatSchema,
    dataSource: { ...source, fetch: (request) => cutPage(source.fetch(request).nodes, request.page, PAGE_SIZE) },
  });
  return {
    run: () => void runtime.setPage(flatPath, { number: 2 }),
    dispose() {
      const { page, rowCount } = runtime.read(topics.level(flatPath))!;
      if (page?.number !== 2 || rowCount !== PAGE_SIZE) throw new Error("page 2 is not listed");
      runtime.dispose();
    },
  };
}

/** One cell in the middle of the source's rows is written, saved and fetched again, which moves its row to the top. Another cell was saved before, as by a user who has worked for a while. */
function prepareSaveInSortedList(): Prepared {
  const runtime = createGridRuntime({
    schema: flatSchema,
    dataSource: createSortableSource(ROW_COUNT),
    initialQueries: { rows: BY_TOTAL },
  });
  runtime.writeCells(flatPath, createTotalCellWrite(1));
  const middle = ROW_COUNT >> 1;
  return {
    run: () => void runtime.writeCells(flatPath, createTotalCellWrite(middle)),
    dispose() {
      expectSortedByTotal(runtime);
      const firstRows = ListedRows.between(runtime.read(topics.listedRows(flatPath))!, 0, 2);
      if (!firstRows.some(({ id }) => RowId.rowKey(id) === `r${middle}`)) throw new Error("the saved row did not move");
      runtime.dispose();
    },
  };
}

const QUERIES_AND_PAGES: readonly Scenario[] = [
  {
    // The source cuts the page and the grid stores it. Neither reads the rows of another page.
    name: "A page turn",
    cases: [
      {
        label: `at ${formatCount(ROW_COUNT)} rows, pages of ${PAGE_SIZE}, in-memory source`,
        status: "measured",
        prepare: preparePageTurn,
      },
    ],
  },
  {
    // The in-memory source reports each save, so the list is fetched again. It keeps the sorted order, and places only the row that changed.
    name: "A cell saved in a sorted list",
    cases: [
      {
        label: `of ${formatCount(ROW_COUNT)} rows, and fetched again, in-memory source`,
        status: "measured",
        prepare: prepareSaveInSortedList,
      },
    ],
  },
];

// ============================================================================
// Editing
// ============================================================================

const EDITED_COLUMNS = ["total", "name"];
const editableSchema = {
  rootLevelName: "rows",
  levels: {
    rows: { columns: EDITED_COLUMNS.map((id) => ({ id, edit: { startsOn: ["tab"] as const } })), childLevels: [] },
  },
};

/** A grid of `rowCount` flat rows with an editor open on the first cell, and that edit's id. */
function createGridWithOpenEditor(rowCount: number): { readonly runtime: GridRuntime; readonly editId: number } {
  const runtime = createGridRuntime({
    schema: editableSchema,
    dataSource: createInMemoryDataSource(createFlatRows(rowCount)),
    areDetailsExpandedByDefault: false,
  });
  const at = { rowId: RowId.createForEntity(flatPath, "r0"), colId: EDITED_COLUMNS[0]! };
  runtime.openEdit({ kind: "enter" }, at);
  return { runtime, editId: runtime.read(topics.cell(at.rowId, at.colId))!.edit!.editId };
}

const typeCharacter = (runtime: GridRuntime, editId: number, index: number): void =>
  void runtime.reportEditValue(editId, { kind: "value", value: index });

/** How many listeners a typed character calls, with one on every topic that says anything of the edited cell. The budget is none. */
function countTopicsWokenByTyping(rowCount: number): string {
  const { runtime, editId } = createGridWithOpenEditor(rowCount);
  const rowId = RowId.createForEntity(flatPath, "r0");
  let wokenCount = 0;
  for (const topic of [
    topics.grid(),
    topics.cursor(),
    topics.failedWrites(),
    topics.level(flatPath),
    topics.rowSequence(flatPath),
    topics.listedRows(flatPath),
    topics.row(rowId),
    topics.rowValues(rowId),
    ...EDITED_COLUMNS.map((colId) => topics.cell(rowId, colId)),
  ] as readonly Topic<unknown>[])
    runtime.subscribe(topic, () => void wokenCount++);
  for (let index = 0; index < PRESS_COUNT; index++) typeCharacter(runtime, editId, index);
  runtime.dispose();
  return `${(wokenCount / PRESS_COUNT).toFixed(2)} topics woken a character`;
}

const EDITING_SIZES = [1_000, 100_000, 1_000_000];
const EDITING: readonly Scenario[] = [
  {
    // What a user does all day while editing: a character costs a report that wakes nobody, and a Tab ends one edit and opens the next.
    name: "An open editor",
    cases: [
      ...EDITING_SIZES.map((rowCount): Case => ({
        label: `${formatCount(PRESS_COUNT)} characters typed over ${formatCount(rowCount)} rows`,
        status: "measured",
        prepare: () => {
          const { runtime, editId } = createGridWithOpenEditor(rowCount);
          return pressing(runtime, [flatPath], (index) => typeCharacter(runtime, editId, index));
        },
        count: () => countTopicsWokenByTyping(rowCount),
      })),
      ...EDITING_SIZES.map((rowCount): Case => ({
        label: `${formatCount(PRESS_COUNT)} Tabs from editor to editor over ${formatCount(rowCount)} rows`,
        status: "measured",
        prepare: () => {
          const { runtime } = createGridWithOpenEditor(rowCount);
          return pressing(runtime, [flatPath], () => pressKey(runtime, "Tab", false, "editor"));
        },
      })),
    ],
  },
];

// ============================================================================
// Scrolling
// ============================================================================

const SCROLL_STEP_COUNT = 40;
/** As many as the renderer mounts in a view 800 px high: 23 in view, and the rest above and below it. */
const MOUNTED_ROW_COUNT = 46;
const SCROLLED_COLUMNS = Array.from({ length: 8 }, (_, index) => ({ id: `c${index}` }));
const scrolledSchema = { rootLevelName: "rows", levels: { rows: { columns: SCROLLED_COLUMNS, childLevels: [] } } };

/**
 * Steps of a fling in a grid of `mountedRows: "reported"`, each to rows of which none was mounted
 * before. A step does what the renderer does with the runtime: it reports the mounted rows, reads the
 * new rows and cells, takes away the listeners of the old ones, and listens to the new ones. React
 * reads each view once more after it has subscribed.
 */
function prepareScroll(rowCount: number): Prepared {
  const nodes = Array.from({ length: rowCount }, (_, index): RowNode => ({
    rowKey: `r${index}`,
    levelName: "rows",
    values: Object.fromEntries(SCROLLED_COLUMNS.map(({ id }, column) => [id, scrambled(index + column)])),
  }));
  const runtime = createGridRuntime({
    schema: scrolledSchema,
    dataSource: createInMemoryDataSource(nodes),
    mountedRows: "reported",
  });
  const sequence = runtime.read(topics.rowSequence(flatPath))!;
  const ignoreChange = () => {};
  let unsubscribes: readonly (() => void)[] = [];

  function mountRows(from: number): void {
    const to = from + MOUNTED_ROW_COUNT;
    const reply = runtime.dispatch({ do: "setMountedRows", path: flatPath, rows: { from, to } });
    if (!reply.ok) throw new Error(`setMountedRows: refused, ${reply.refusal.why}`);
    const mountedTopics: readonly Topic<unknown>[] = ListedRows.referencesBetween(sequence, from, to).flatMap(
      ({ id }) => [topics.row(id), ...SCROLLED_COLUMNS.map((column) => topics.cell(id, column.id))],
    );
    for (const topic of mountedTopics) runtime.getSnapshot(topic);
    for (const unsubscribe of unsubscribes) unsubscribe();
    unsubscribes = mountedTopics.map((topic) => {
      const unsubscribe = runtime.subscribe(topic, ignoreChange);
      runtime.getSnapshot(topic);
      return unsubscribe;
    });
  }

  // The first read by id builds the list's index of its keys, once, so it is outside the time.
  mountRows(0);
  return {
    run() {
      for (let step = 1; step <= SCROLL_STEP_COUNT; step++) {
        mountRows((step * MOUNTED_ROW_COUNT) % Math.max(1, rowCount - MOUNTED_ROW_COUNT));
      }
    },
    dispose: () => runtime.dispose(),
  };
}

const SELECTED_SCROLL_STEP_COUNT = 20;

/** Steps of a scroll past orders that are all expanded and all selected, while something reads the selected rows. Each level that opens must cost nothing for the rows selected in another. */
function prepareScrollOverSelectedOrders(orderCount: number): Prepared {
  const runtime = createGridRuntime({
    schema: ordersSchema,
    dataSource: createInMemoryDataSource(createOrders(orderCount, 1)),
    mountedRows: "reported",
    areDetailsExpandedByDefault: true,
  });
  const mountOrders = (from: number): void => {
    const rows = { from, to: from + MOUNTED_ROW_COUNT };
    const reply = runtime.dispatch({ do: "setMountedRows", path: ordersPath, rows });
    if (!reply.ok) throw new Error(`setMountedRows: refused, ${reply.refusal.why}`);
  };
  mountOrders(0);
  runtime.subscribe(topics.selectedRows(), () => {});
  runtime.dispatch({ do: "setAllRowsSelected", path: ordersPath, areSelected: true });
  return {
    run() {
      for (let step = 1; step <= SELECTED_SCROLL_STEP_COUNT; step++) mountOrders(step * MOUNTED_ROW_COUNT);
    },
    dispose: () => runtime.dispose(),
  };
}

// ============================================================================
// A paste
// ============================================================================

/** Columns that a paste can write. Nothing draws them. */
const pastedColumns: readonly ColumnSchema[] = [
  {
    id: "total",
    name: "Total",
    renderCell: () => null,
    edit: { editor: () => null, startsOn: [], parseText: parseNumber },
  },
  { id: "name", name: "Name", renderCell: () => null, edit: { editor: () => null, startsOn: [] } },
];
const pasteSchema: GridSchema = {
  rootLevelName: "rows",
  levels: {
    rows: { name: "rows", columns: pastedColumns, options: {}, childLevels: [] },
  },
};

/** What a paste does once the browser has given the text, with the cursor on the first cell. The data source answers "saved" at once and does no work. */
function preparePasteOfText(): Prepared {
  const nodes = createFlatRows();
  const text = Array.from({ length: UNSAVED_WRITE_COUNT / 2 }, (_, row) => `${-1 - row}\tPasted ${row}`).join("\n");
  const runtime = createGridRuntime({
    schema: pasteSchema,
    dataSource: { fetch: () => ({ nodes }), commit: (_path, operations) => operations.map(() => ({ kind: "saved" })) },
    areDetailsExpandedByDefault: false,
  });
  const firstRowId = RowId.createForEntity(flatPath, "r0");
  runtime.dispatch({ do: "moveCursor", to: { rowId: firstRowId, colId: "total" } });
  return {
    async run() {
      const placed = await placePaste(runtime, rowsOfText(text))!;
      if (placed.cells.length !== UNSAVED_WRITE_COUNT) throw new Error("the text was not matched to every cell");
      runtime.writeCells(placed.path, placed.cells);
      if (runtime.read(topics.grid()).hasUnfinishedWrites) throw new Error("the paste is not saved");
    },
    dispose() {
      if (runtime.read(topics.rowValues(firstRowId))?.name !== "Pasted 0") throw new Error("the paste was not written");
      runtime.dispose();
    },
  };
}

// ============================================================================
// The eleven scenarios of section 17, and the cases of each
// ============================================================================

const SECTION_17: readonly Scenario[] = [
  {
    // A cell write and its answer "saved", through `transition`: law 10; the array copy in Listed rows; writing a saved value into the rows.
    name: "A cell write",
    cases: [
      ...[1_000, ROW_COUNT, LARGE_ROW_COUNT].map((rowCount): Case => ({
        label: `at ${formatCount(rowCount)} rows`,
        status: "measured",
        prepare: () => prepareCellWrite(writeAndSaveFirstCell(createLoadedState(rowCount))),
      })),
      {
        // The answer is that of the commit that was out, which has all the writes that were unsaved.
        label: `at ${formatCount(ROW_COUNT)} rows, with ${formatCount(UNSAVED_WRITE_COUNT)} writes unsaved`,
        status: "measured",
        prepare: () => prepareCellWrite(writeUnsavedCells(writeAndSaveFirstCell(createLoadedState(ROW_COUNT)))),
      },
      // No write or read by key came before, so an index of the rows' keys that the load had not built would be in this time.
      ...[ROW_COUNT, LARGE_ROW_COUNT].map((rowCount): Case => ({
        label: `at ${formatCount(rowCount)} rows, the first into its level`,
        status: "measured",
        prepare: () => prepareCellWrite(createLoadedState(rowCount)),
      })),
    ],
  },
  {
    // A row inserted and a row removed by command, each step from the request to the data source's answer: the array copy in Listed rows, and the child levels followed.
    name: "A row inserted, and a row removed",
    cases: [1_000, ROW_COUNT, LARGE_ROW_COUNT].flatMap((rowCount) => [
      ...ROW_STEPS.map(({ label, stateBefore, step }): Case => ({
        label: `${label}, at ${formatCount(rowCount)} rows`,
        status: "measured",
        prepare: () => {
          const state = stateBefore(createStateOfOrders(rowCount));
          return { run: () => void step(state), dispose: () => {} };
        },
      })),
      {
        label: `inserted, saved and fetched again, in-memory source, at ${formatCount(rowCount)} rows`,
        status: "measured",
        prepare: () => {
          const runtime = createRuntimeOfNewOrders(rowCount);
          return {
            run() {
              const added = runtime.addDraft(ordersPath, { customer: "New" });
              if (!added.ok || !added.rowId) throw new Error("no row was added");
              void runtime.submitDraft(ordersPath, RowId.rowKey(added.rowId));
            },
            dispose() {
              expectRowCount(runtime, rowCount + 1);
              runtime.dispose();
            },
          };
        },
      },
      {
        label: `removed and fetched again, in-memory source, at ${formatCount(rowCount)} rows`,
        status: "measured",
        prepare: () => {
          const runtime = createRuntimeOfNewOrders(rowCount);
          return {
            run: () => void runtime.removeRows(ordersPath, [REMOVED_KEY]),
            dispose() {
              expectRowCount(runtime, rowCount - 1);
              runtime.dispose();
            },
          };
        },
      },
    ]),
  },
  {
    // A press on a header: `setQuery` with a sort by a number column, the in-memory source's sort, and the answer stored.
    name: "A sort",
    cases: [ROW_COUNT, LARGE_ROW_COUNT].map((rowCount) => ({
      label: `of ${formatCount(rowCount)} rows by a number, in-memory source`,
      status: "measured",
      prepare: () => prepareSort(rowCount),
    })),
  },
  {
    // A refresh of 100,000 rows from a data source that names no change: the comparison in Listed rows, and what wakes when every row is a new object and the report says "all".
    name: "A refresh from a data source that names no change",
    cases: [
      {
        label: `of ${formatCount(ROW_COUNT)} rows: the same rows in a new list`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          const source = createSourceNamingNoChange(rows);
          const runtime = createGridRuntime({
            schema: flatSchema,
            dataSource: source,
            areDetailsExpandedByDefault: false,
          });
          const newList = [...rows];
          return { run: () => source.replaceNodes(newList), dispose: () => runtime.dispose() };
        },
      },
      {
        label: `of ${formatCount(ROW_COUNT)} rows: every row a new object`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          const source = createSourceNamingNoChange(rows);
          const runtime = createGridRuntime({
            schema: flatSchema,
            dataSource: source,
            areDetailsExpandedByDefault: false,
          });
          const newRows = rows.map((row) => ({ ...row }));
          return { run: () => source.replaceNodes(newRows), dispose: () => runtime.dispose() };
        },
      },
    ],
  },
  {
    // A paste of 5,000 cells: the text matched to cells, one commit of them all, and its one answer.
    name: "A paste",
    cases: [
      {
        label: `of ${formatCount(UNSAVED_WRITE_COUNT)} cells: from the block of text until all are saved, data source left out`,
        status: "measured",
        prepare: preparePasteOfText,
      },
      {
        // From the write until the last answer: rows in memory answer inside the call, one commit for all.
        label: `of ${formatCount(UNSAVED_WRITE_COUNT)} cells: written in memory, until all are saved`,
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: flatSchema,
            dataSource: createInMemoryDataSource(createFlatRows(ROW_COUNT)),
            areDetailsExpandedByDefault: false,
          });
          return {
            run: () => {
              runtime.writeCells(flatPath, UNSAVED_CELLS);
              if (runtime.read(topics.grid()).hasUnfinishedWrites) throw new Error("the paste is not saved");
            },
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        // What drawing the level costs while the paste is not saved.
        label: "of 5,000 cells: pendingAt once",
        status: "measured",
        prepare: () => {
          const { path, sync } = createPaste(5_000);
          return { run: () => void DataSync.pendingAt(sync, path), dispose: () => {} };
        },
      },
    ],
  },
  {
    // 1,000 detail levels opened at once: Open levels and the effects index.
    name: "Detail levels opened at once",
    cases: [
      {
        label: `${formatCount(DETAIL_LEVEL_COUNT)} levels`,
        status: "measured",
        prepare: () => {
          const orders = createOrders(DETAIL_LEVEL_COUNT);
          let runtime: GridRuntime | undefined;
          return {
            run: () =>
              void (runtime = createGridRuntime({
                schema: ordersSchema,
                dataSource: createInMemoryDataSource(orders),
                areDetailsExpandedByDefault: true,
              })),
            dispose: () => runtime?.dispose(),
          };
        },
      },
    ],
  },
  {
    // A derive of 100,000 rows, flat, tree and grouped: Listed rows; whether a denser layout is worth it. Flat is a load and a read of every row once.
    name: "A derive",
    cases: [
      {
        label: `of ${formatCount(ROW_COUNT)} rows, flat: load, and read every row once`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          let runtime: GridRuntime | undefined;
          return {
            run: () => {
              const made = (runtime = createGridRuntime({
                schema: flatSchema,
                dataSource: createInMemoryDataSource(rows),
                areDetailsExpandedByDefault: false,
              }));
              const sequence = made.read(topics.rowSequence(LevelPath.root(flatSchema.rootLevelName)))!;
              for (const reference of ListedRows.referencesBetween(sequence, 0, ListedRows.count(sequence)))
                made.read(topics.row(reference.id));
            },
            dispose: () => runtime?.dispose(),
          };
        },
      },
      ...treeToggleCases(ROW_COUNT, "", () => createTreeState(ROW_COUNT)),
      ...treeToggleCases(ROW_COUNT, ", the lines of each open", () => createTreeStateWithLinesOpen(ROW_COUNT)),
      ...treeToggleCases(LARGE_ROW_COUNT, "", () => createTreeState(LARGE_ROW_COUNT)),
      ...treeWriteCases(LARGE_ROW_COUNT),
      {
        // What a host's `fetch` pays for each answer. The grid then has a tree like the ones above.
        label: `of ${formatCount(ROW_COUNT)} rows: laid out in 1,000 groups, with a total`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          const total = { id: "total", aggregate: "sum" } as const;
          const thousandth = { id: "total", group: { getKey: (value: unknown) => Number(value) % 1_000 } };
          return { run: () => void layOutByGroups(rows, [thousandth], [total]), dispose: () => {} };
        },
      },
    ],
  },
  {
    // An arrow key held for a second: the topics a cursor move wakes. A press costs the same however many rows there are.
    name: "An arrow key held",
    cases: [
      {
        label: `${formatCount(PRESS_COUNT)} Downs over ${formatCount(ROW_COUNT)} orders, every tenth expanded with 3 lines`,
        status: "measured",
        prepare: () => {
          const runtime = createOrdersEveryTenthExpanded();
          return pressing(runtime, [LevelPath.root(ordersSchema.rootLevelName)], () => pressKey(runtime, "ArrowDown"));
        },
        count: countTopicsWoken,
      },
      ...[1_000, ROW_COUNT, 1_000_000].map((rowCount): Case => ({
        label: `${formatCount(PRESS_COUNT)} Downs over ${formatCount(rowCount)} flat rows`,
        status: "measured",
        prepare: () => prepareHeldOverFlatRows(rowCount),
      })),
    ],
  },
  {
    // A scroll through 100,000 rows: the cost of a subscription per mounted cell.
    name: "A scroll",
    cases: [
      ...[1_000, ROW_COUNT].map((rowCount): Case => ({
        label: `${SCROLL_STEP_COUNT} steps through ${formatCount(rowCount)} rows, each to ${MOUNTED_ROW_COUNT} other rows of ${SCROLLED_COLUMNS.length} cells`,
        status: "partial",
        part: "the report and the listeners, not React or the browser",
        prepare: () => prepareScroll(rowCount),
      })),
      ...[1_000, ORDER_COUNT].map((orderCount): Case => ({
        label: `${SELECTED_SCROLL_STEP_COUNT} steps through ${formatCount(orderCount)} selected orders, each of which opens the lines of ${MOUNTED_ROW_COUNT} others`,
        status: "partial",
        part: "the report, the fetches and a reader of the selected rows, not React or the browser",
        prepare: () => prepareScrollOverSelectedOrders(orderCount),
      })),
    ],
  },
  {
    // Dispose of a grid with 100,000 rows: that nothing is left held.
    name: "Dispose",
    cases: [
      {
        label: `of a grid with ${formatCount(ROW_COUNT)} rows`,
        status: "partial",
        part: "the time of dispose, not what is left held",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: flatSchema,
            dataSource: createInMemoryDataSource(createFlatRows()),
            areDetailsExpandedByDefault: false,
          });
          return { run: () => runtime.dispose(), dispose: () => {} };
        },
      },
    ],
  },
  {
    // Scrolling to the end of a list of 1,000,000 rows that loads in parts, with a save on the way: the parts, and putting saves on an answer.
    name: "Scrolling to the end",
    cases: [{ label: "of 1,000,000 rows that load in parts, with a save on the way", status: "waits", arc: 13 }],
  },
];

// What `pnpm bench` measured before the table: 10,000 orders of 10 lines.
const ORDERS_AND_LINES: readonly Scenario[] = [
  {
    // What a grid does most, over rows in memory: load, expand and collapse a row, and take new rows.
    name: `${formatCount(ORDER_COUNT)} orders of ${LINE_COUNT} lines`,
    cases: [
      {
        label: "load, every order expanded",
        status: "measured",
        prepare: () => {
          const orders = createOrders(ORDER_COUNT);
          let runtime: GridRuntime | undefined;
          return {
            run: () =>
              void (runtime = createGridRuntime({
                schema: ordersSchema,
                dataSource: createInMemoryDataSource(orders),
                areDetailsExpandedByDefault: true,
              })),
            dispose: () => runtime?.dispose(),
          };
        },
      },
      {
        label: "load, every order collapsed",
        status: "measured",
        prepare: () => {
          const orders = createOrders(ORDER_COUNT);
          let runtime: GridRuntime | undefined;
          return {
            run: () =>
              void (runtime = createGridRuntime({
                schema: ordersSchema,
                dataSource: createInMemoryDataSource(orders),
                areDetailsExpandedByDefault: false,
              })),
            dispose: () => runtime?.dispose(),
          };
        },
      },
      {
        label: "collapse one order of many that are expanded",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: ordersSchema,
            dataSource: createInMemoryDataSource(createOrders(ORDER_COUNT)),
            areDetailsExpandedByDefault: true,
          });
          const { id } = ListedRows.referencesBetween(
            runtime.read(topics.rowSequence(LevelPath.root(ordersSchema.rootLevelName)))!,
            ORDER_COUNT >> 1,
            (ORDER_COUNT >> 1) + 1,
          )[0]!;
          return {
            run: () => void runtime.dispatch({ do: "setDetailsExpanded", rowId: id, isExpanded: false }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "expand one order of many that are collapsed",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: ordersSchema,
            dataSource: createInMemoryDataSource(createOrders(ORDER_COUNT)),
            areDetailsExpandedByDefault: false,
          });
          const { id } = ListedRows.referencesBetween(
            runtime.read(topics.rowSequence(LevelPath.root(ordersSchema.rootLevelName)))!,
            ORDER_COUNT >> 1,
            (ORDER_COUNT >> 1) + 1,
          )[0]!;
          return {
            run: () => void runtime.dispatch({ do: "setDetailsExpanded", rowId: id, isExpanded: true }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "expand all, every order collapsed",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: ordersSchema,
            dataSource: createInMemoryDataSource(createOrders(ORDER_COUNT)),
            areDetailsExpandedByDefault: false,
          });
          return {
            run: () => void runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded: true }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "collapse all, every order expanded",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: ordersSchema,
            dataSource: createInMemoryDataSource(createOrders(ORDER_COUNT)),
            areDetailsExpandedByDefault: true,
          });
          return {
            run: () => void runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded: false }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "collapse and expand again one order of many that are expanded",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: ordersSchema,
            dataSource: createInMemoryDataSource(createOrders(ORDER_COUNT)),
            areDetailsExpandedByDefault: true,
          });
          const { id } = ListedRows.referencesBetween(
            runtime.read(topics.rowSequence(LevelPath.root(ordersSchema.rootLevelName)))!,
            ORDER_COUNT >> 1,
            (ORDER_COUNT >> 1) + 1,
          )[0]!;
          return {
            run: () => {
              runtime.dispatch({ do: "setDetailsExpanded", rowId: id, isExpanded: false });
              runtime.dispatch({ do: "setDetailsExpanded", rowId: id, isExpanded: true });
            },
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "one order changed, every order expanded",
        status: "measured",
        prepare: () => {
          const orders = createOrders(ORDER_COUNT);
          const source = createInMemoryDataSource(orders);
          const runtime = createGridRuntime({
            schema: ordersSchema,
            dataSource: source,
            areDetailsExpandedByDefault: true,
          });
          const withOneChanged = orders.map((order, index) =>
            index === ORDER_COUNT >> 1 ? { ...order, values: { customer: "Contoso" } } : order,
          );
          return { run: () => source.replaceRows(withOneChanged), dispose: () => runtime.dispose() };
        },
      },
    ],
  },
];

// ============================================================================
// The cursor
// ============================================================================

/** How many rows a refresh drops from the cursor's row on: the run a landing passes over. */
const DROPPED = Math.min(10_000, ROW_COUNT >> 1);

/** A grid of the flat rows from an in-memory source, the cursor pressed onto the middle row's total when `hasCursor`, and a refresh that drops that row and the `DROPPED - 1` after it. */
function prepareDroppingRefresh(hasCursor: boolean): Prepared {
  const rows = createFlatRows();
  const source = createInMemoryDataSource(rows);
  const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, areDetailsExpandedByDefault: false });
  const middle = ROW_COUNT >> 1;
  if (hasCursor) {
    const { id } = ListedRows.referencesBetween(
      runtime.read(topics.rowSequence(LevelPath.root(flatSchema.rootLevelName)))!,
      middle,
      middle + 1,
    )[0]!;
    runtime.dispatch({ do: "press", rowId: id, colId: "total", isDouble: false });
  }
  const without = [...rows.slice(0, middle), ...rows.slice(middle + DROPPED)];
  return { run: () => source.replaceRows(without), dispose: () => runtime.dispose() };
}

const CURSOR: readonly Scenario[] = [
  {
    // The keys that read the most: a step into or out of each level, a row for each one passed over, or a page of steps.
    name: `Longer moves than an arrow's, at ${formatCount(ROW_COUNT)} rows`,
    cases: [
      {
        label: `${formatCount(PRESS_COUNT)} of Ctrl+End and Ctrl+Home in turn, 3 levels deep`,
        status: "measured",
        prepare: prepareGridEnds,
      },
      {
        label: `one Down of a row cursor over ${formatCount(SUMMARY_ROW_COUNT)} summaries`,
        status: "measured",
        prepare: prepareDownOverSummaryRows,
      },
      {
        label: `${formatCount(PRESS_COUNT)} Page Downs of ${ROWS_PER_PAGE} rows`,
        status: "measured",
        prepare: preparePageDown,
      },
    ],
  },
  {
    // Placing the cursor is bounded whatever the rows; when its row leaves, the landing reads only the rows that left next to it.
    name: `The cursor at ${formatCount(ROW_COUNT)} rows`,
    cases: [
      {
        label: "placed by a press",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({
            schema: flatSchema,
            dataSource: createInMemoryDataSource(createFlatRows()),
            areDetailsExpandedByDefault: false,
          });
          const { id } = ListedRows.referencesBetween(
            runtime.read(topics.rowSequence(LevelPath.root(flatSchema.rootLevelName)))!,
            ROW_COUNT >> 1,
            (ROW_COUNT >> 1) + 1,
          )[0]!;
          return {
            run: () => void runtime.dispatch({ do: "press", rowId: id, colId: "total", isDouble: false }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: `a refresh that drops the cursor's row and the ${formatCount(DROPPED - 1)} after it`,
        status: "measured",
        prepare: () => prepareDroppingRefresh(true),
      },
      {
        label: `the same refresh, with no cursor`,
        status: "measured",
        prepare: () => prepareDroppingRefresh(false),
      },
    ],
  },
];

// ============================================================================
// Measuring
// ============================================================================

/** The median time of `run`, each run on what `prepare` made for it alone. */
async function measure(prepare: () => Prepared): Promise<number> {
  const times: number[] = [];
  for (let index = 0; index < RUN_COUNT; index++) {
    const prepared = prepare();
    const began = performance.now();
    await prepared.run();
    times.push(performance.now() - began);
    prepared.dispose();
    // Ends the job, which a promise alone does not: what a `WeakRef` was made of or read from
    // lives until its job ends, and the in-memory source holds each table by one. Without this, every run's rows stay.
    await new Promise((resolve) => setImmediate(resolve));
  }
  times.sort((a, b) => a - b);
  return times[RUN_COUNT >> 1]!;
}

// ============================================================================
// Heap
// ============================================================================

/** What a grid holds after its step: the heap used while it is live, less the heap once it is disposed, each after a full collection. The data source's own rows are held in both, so they are left out. */
const HEAP_CASES: readonly { readonly label: string; readonly prepare: () => Prepared }[] = [
  ["load, every order collapsed", false, false],
  ["load, every order expanded", true, false],
  ["load with every order expanded, then collapse all", true, true],
].map(([label, areDetailsExpanded, isCollapsingAll]) => ({
  label: label as string,
  prepare: () => {
    let runtime: GridRuntime | undefined;
    const source = createInMemoryDataSource(createOrders(ORDER_COUNT));
    return {
      run: () => {
        runtime = createGridRuntime({
          schema: ordersSchema,
          dataSource: source,
          areDetailsExpandedByDefault: areDetailsExpanded as boolean,
        });
        if (isCollapsingAll) runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded: false });
      },
      dispose: () => runtime?.dispose(),
    };
  },
}));

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

/** The heap, in megabytes, that the grid `prepare` makes holds after its run, its data source left out. */
async function heapHeldBy(prepare: () => Prepared): Promise<number> {
  const settled = async () => {
    // What was let go lives until its job ends, as in `measure`.
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();
    return process.memoryUsage().heapUsed;
  };
  const prepared = prepare();
  await prepared.run();
  const live = await settled();
  prepared.dispose();
  return (live - (await settled())) / 2 ** 20;
}

const figures: Figure[] = [];
for (const { name, cases } of [...SECTION_17, ...QUERIES_AND_PAGES, ...ORDERS_AND_LINES, ...CURSOR, ...EDITING]) {
  if (ONLY !== undefined && !name.includes(ONLY)) continue;
  for (const each of cases) {
    const medianMilliseconds = each.status === "waits" ? null : await measure(each.prepare);
    figures.push({
      scenario: name,
      case: each,
      medianMilliseconds,
      counted: each.status === "measured" ? each.count?.() : undefined,
    });
  }
}

const heapFigures: { readonly label: string; readonly heldMegabytes: number }[] = [];
if (ONLY === undefined)
  for (const { label, prepare } of HEAP_CASES) heapFigures.push({ label, heldMegabytes: await heapHeldBy(prepare) });

if (IS_JSON_OUTPUT) {
  const asJson = figures.map(({ scenario, case: each, medianMilliseconds, counted }) => ({
    scenario,
    case: each.label,
    status: each.status,
    ...(each.status === "partial" && { part: each.part }),
    ...(each.status === "waits" && { arc: each.arc }),
    ...(counted !== undefined && { counted }),
    medianMs: medianMilliseconds,
  }));
  console.log(
    JSON.stringify(
      {
        rowCount: ROW_COUNT,
        detailLevelCount: DETAIL_LEVEL_COUNT,
        orderCount: ORDER_COUNT,
        lineCount: LINE_COUNT,
        runCount: RUN_COUNT,
        figures: asJson,
        heap: heapFigures,
      },
      null,
      2,
    ),
  );
} else {
  console.log(
    `${formatCount(ROW_COUNT)} rows, ${formatCount(DETAIL_LEVEL_COUNT)} detail levels, ${formatCount(ORDER_COUNT)} orders of ${LINE_COUNT} lines; median of ${RUN_COUNT} runs`,
  );
  for (const { scenario, case: each, medianMilliseconds, counted } of figures) {
    const what = `${scenario}: ${each.label}`.padEnd(100);
    const figure = medianMilliseconds === null ? "".padStart(11) : `${medianMilliseconds.toFixed(2).padStart(8)} ms`;
    const note =
      each.status === "waits"
        ? `waits for arc ${each.arc}`
        : each.status === "partial"
          ? `partial: ${each.part}`
          : (counted ?? "");
    console.log(`${what} ${figure}  ${note}`.trimEnd());
  }
  if (heapFigures.length > 0)
    console.log(
      `Heap held by the grid, ${formatCount(ORDER_COUNT)} orders of ${LINE_COUNT} lines, the data source left out:`,
    );
  for (const { label, heldMegabytes } of heapFigures)
    console.log(`${label.padEnd(100)} ${heldMegabytes.toFixed(1).padStart(8)} MB`);
}
