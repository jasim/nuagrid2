import { createInMemoryDataSource, type DataSource, type FetchAnswer } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import { NodeArrangement, NodeTable } from "../src/core/node-table";
import { LevelPath, type OutsideRowsChange, type RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createGridRuntime, type GridRuntime } from "../src/shell";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";

// The benchmark scenarios of section 17 of the proposal, and what `pnpm bench`
// printed before them. Run `pnpm bench` from the repository root; `pnpm bench --json`
// prints the same figures as JSON, so an arc's base and head can be run one after the other and compared.
// A time is never a failing check: nothing here asserts on one.
// No topic is subscribed to in any case, so no figure has a listener's work in it.
//
// Sizes, each lowered by an environment variable for a quick run:
const ROWS = parseSize("BENCH_ROWS", 100_000);
const DETAIL_LEVELS = parseSize("BENCH_DETAIL_LEVELS", 1_000);
const ORDERS = parseSize("BENCH_ORDERS", 10_000);
const LINES = parseSize("BENCH_LINES", 10);
const RUNS = parseSize("BENCH_RUNS", 15);
const AS_JSON = process.argv.includes("--json");
/** Runs only the scenarios whose name has this text, and no heap case: `BENCH_ONLY=cursor pnpm bench`. */
const ONLY = process.env.BENCH_ONLY;

/** The size the environment gives under `name`, or `defaultSize` without one. Throws for what is not a whole number of 1 or more. */
function parseSize(name: string, defaultSize: number): number {
  const text = process.env[name];
  if (text === undefined) return defaultSize;
  const size = Number(text);
  if (!Number.isInteger(size) || size < 1) throw new Error(`${name}: expected a whole number of 1 or more, got "${text}"`);
  return size;
}

const formatCount = (size: number) => size.toLocaleString("en-US");

// ============================================================================
// Types
// ============================================================================

/** What one run needs, made outside the time, and `run`, the step that is timed. */
type Prepared = { readonly run: () => void; readonly dispose: () => void };

/** One row of the table. `prepare` makes a grid of its own for each run. */
type Case = { readonly label: string } & (
  | { readonly status: "measured"; readonly prepare: () => Prepared }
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

type Figure = { readonly scenario: string; readonly case: Case; readonly medianMs: number | null };

// ============================================================================
// Rows and data sources
// ============================================================================

const flatSchema = { rootLevel: "rows", levels: { rows: { columns: [{ id: "total" }, { id: "name" }], childLevels: [] } } };
const scrambled = (index: number) => (Math.imul(index + 1, 2654435761) >>> 0) % 1_000_003;
const flatRow = (index: number): RowNode => ({ rowKey: `r${index}`, levelName: "rows", values: { total: scrambled(index), name: `Customer ${index}` } });
const createFlatRows = (): RowNode[] => Array.from({ length: ROWS }, (_, index) => flatRow(index));

const ordersSchema = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const createOrders = (orderCount: number): RowNode[] =>
  Array.from({ length: orderCount }, (_, order) => ({
    rowKey: `o${order}`,
    levelName: "orders",
    values: { customer: `Customer ${order}` },
    childLevels: {
      lines: Array.from({ length: LINES }, (_, line) => ({ rowKey: `l${line}`, levelName: "lines", values: { sku: `SKU-${line}` } })),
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
      for (const listener of [...listeners]) listener({ path: LevelPath.root(flatSchema.rootLevel), changedUnder: "all" });
    },
  } satisfies DataSource & { replaceNodes(nodes: FetchAnswer["nodes"]): void };
}

// ============================================================================
// The eleven scenarios of section 17, and the cases of each
// ============================================================================

const SECTION_17: readonly Scenario[] = [
  {
    // A cell write at 1,000 and at 100,000 rows: law 10; the array copy in Listed rows; writing a saved value into the rows.
    name: "A cell write",
    cases: [
      { label: "at 1,000 rows", status: "waits", arc: 7 },
      { label: `at ${formatCount(ROWS)} rows`, status: "waits", arc: 7 },
    ],
  },
  {
    // A row inserted and a row removed at 100,000 rows: the derive, and the child levels followed.
    name: "A row inserted, and a row removed",
    cases: [
      {
        label: `inserted at ${formatCount(ROWS)} rows`,
        status: "partial",
        part: "by the source's updateRows, not by a command; flat rows, so no child levels to follow",
        prepare: () => {
          const source = createInMemoryDataSource(createFlatRows());
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, detailsExpandedByDefault: false });
          const path = LevelPath.root(flatSchema.rootLevel);
          const updates = [{ do: "insert", node: flatRow(ROWS), beforeRowKey: `r${ROWS >> 1}` }] as const;
          return { run: () => source.updateRows(path, updates), dispose: () => runtime.dispose() };
        },
      },
      {
        label: `removed at ${formatCount(ROWS)} rows`,
        status: "partial",
        part: "by the source's updateRows, not by a command; flat rows, so no child levels to follow",
        prepare: () => {
          const source = createInMemoryDataSource(createFlatRows());
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, detailsExpandedByDefault: false });
          const path = LevelPath.root(flatSchema.rootLevel);
          const updates = [{ do: "remove", rowKey: `r${ROWS >> 1}` }] as const;
          return { run: () => source.updateRows(path, updates), dispose: () => runtime.dispose() };
        },
      },
    ],
  },
  {
    // A sort of 100,000 rows: a fetch for another query. Measures the derive, and waking a whole level.
    name: "A sort",
    cases: [
      {
        label: `of ${formatCount(ROWS)} rows`,
        status: "partial",
        part: "the source's arrangement of its table and the level fetched again, not a fetch for another query",
        prepare: () => {
          const made = NodeTable.create(createFlatRows());
          if (!made.ok) throw new Error(made.problem);
          const { table } = made;
          const source = createSourceNamingNoChange(table);
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, detailsExpandedByDefault: false });
          const total = (node: RowNode) => node.values.total as number;
          // The arrangement is the sort, so it is made in the time.
          return {
            run: () => source.replaceNodes(NodeArrangement.arrange(table, { compare: (a, b) => total(a) - total(b) })),
            dispose: () => runtime.dispose(),
          };
        },
      },
    ],
  },
  {
    // A refresh of 100,000 rows from a data source that names no change: the comparison in Listed rows, and what wakes when every row is a new object and the report says "all".
    name: "A refresh from a data source that names no change",
    cases: [
      {
        label: `of ${formatCount(ROWS)} rows: the same rows in a new list`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          const source = createSourceNamingNoChange(rows);
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, detailsExpandedByDefault: false });
          const newList = [...rows];
          return { run: () => source.replaceNodes(newList), dispose: () => runtime.dispose() };
        },
      },
      {
        label: `of ${formatCount(ROWS)} rows: every row a new object`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          const source = createSourceNamingNoChange(rows);
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, detailsExpandedByDefault: false });
          const newRows = rows.map((row) => ({ ...row }));
          return { run: () => source.replaceNodes(newRows), dispose: () => runtime.dispose() };
        },
      },
    ],
  },
  {
    // A paste of 5,000 cells: Data sync's list of writes.
    name: "A paste",
    cases: [{ label: "of 5,000 cells", status: "waits", arc: 15 }],
  },
  {
    // 1,000 detail levels opened at once: Open levels and the effects index.
    name: "Detail levels opened at once",
    cases: [
      {
        label: `${formatCount(DETAIL_LEVELS)} levels`,
        status: "measured",
        prepare: () => {
          const orders = createOrders(DETAIL_LEVELS);
          let runtime: GridRuntime | undefined;
          return {
            run: () => void (runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(orders), detailsExpandedByDefault: true })),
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
        label: `of ${formatCount(ROWS)} rows, flat: load, and read every row once`,
        status: "measured",
        prepare: () => {
          const rows = createFlatRows();
          let runtime: GridRuntime | undefined;
          return {
            run: () => {
              const made = (runtime = createGridRuntime({ schema: flatSchema, dataSource: createInMemoryDataSource(rows), detailsExpandedByDefault: false }));
              const sequence = made.read(topics.rowSequence(LevelPath.root(flatSchema.rootLevel)))!;
              for (const ref of ListedRows.refsBetween(sequence, 0, ListedRows.count(sequence))) made.read(topics.row(ref.id));
            },
            dispose: () => runtime?.dispose(),
          };
        },
      },
      { label: `of ${formatCount(ROWS)} rows, as a tree`, status: "waits", arc: 11 },
      { label: `of ${formatCount(ROWS)} rows, grouped`, status: "waits", arc: 11 },
    ],
  },
  {
    // An arrow key held for a second: the topics a cursor move wakes.
    name: "An arrow key held",
    cases: [{ label: "for a second", status: "waits", arc: 5 }],
  },
  {
    // A scroll through 100,000 rows: the cost of a subscription per mounted cell.
    name: "A scroll",
    cases: [{ label: `through ${formatCount(ROWS)} rows`, status: "waits", arc: 14 }],
  },
  {
    // Dispose of a grid with 100,000 rows: that nothing is left held.
    name: "Dispose",
    cases: [
      {
        label: `of a grid with ${formatCount(ROWS)} rows`,
        status: "partial",
        part: "the time of dispose, not what is left held",
        prepare: () => {
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: createInMemoryDataSource(createFlatRows()), detailsExpandedByDefault: false });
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
    name: `${formatCount(ORDERS)} orders of ${LINES} lines`,
    cases: [
      {
        label: "load, every order expanded",
        status: "measured",
        prepare: () => {
          const orders = createOrders(ORDERS);
          let runtime: GridRuntime | undefined;
          return {
            run: () => void (runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(orders), detailsExpandedByDefault: true })),
            dispose: () => runtime?.dispose(),
          };
        },
      },
      {
        label: "load, every order collapsed",
        status: "measured",
        prepare: () => {
          const orders = createOrders(ORDERS);
          let runtime: GridRuntime | undefined;
          return {
            run: () => void (runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(orders), detailsExpandedByDefault: false })),
            dispose: () => runtime?.dispose(),
          };
        },
      },
      {
        label: "collapse one order of many that are expanded",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(createOrders(ORDERS)), detailsExpandedByDefault: true });
          const { id } = ListedRows.refsBetween(runtime.read(topics.rowSequence(LevelPath.root(ordersSchema.rootLevel)))!, ORDERS >> 1, (ORDERS >> 1) + 1)[0]!;
          return {
            run: () => void runtime.dispatch({ do: "setDetailsExpanded", rowId: id, expanded: false }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "expand one order of many that are collapsed",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(createOrders(ORDERS)), detailsExpandedByDefault: false });
          const { id } = ListedRows.refsBetween(runtime.read(topics.rowSequence(LevelPath.root(ordersSchema.rootLevel)))!, ORDERS >> 1, (ORDERS >> 1) + 1)[0]!;
          return {
            run: () => void runtime.dispatch({ do: "setDetailsExpanded", rowId: id, expanded: true }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "expand all, every order collapsed",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(createOrders(ORDERS)), detailsExpandedByDefault: false });
          return {
            run: () => void runtime.dispatch({ do: "setAllDetailsExpanded", path: null, expanded: true }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "collapse all, every order expanded",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(createOrders(ORDERS)), detailsExpandedByDefault: true });
          return {
            run: () => void runtime.dispatch({ do: "setAllDetailsExpanded", path: null, expanded: false }),
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "collapse and expand again one order of many that are expanded",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({ schema: ordersSchema, dataSource: createInMemoryDataSource(createOrders(ORDERS)), detailsExpandedByDefault: true });
          const { id } = ListedRows.refsBetween(runtime.read(topics.rowSequence(LevelPath.root(ordersSchema.rootLevel)))!, ORDERS >> 1, (ORDERS >> 1) + 1)[0]!;
          return {
            run: () => {
              runtime.dispatch({ do: "setDetailsExpanded", rowId: id, expanded: false });
              runtime.dispatch({ do: "setDetailsExpanded", rowId: id, expanded: true });
            },
            dispose: () => runtime.dispose(),
          };
        },
      },
      {
        label: "one order changed, every order expanded",
        status: "measured",
        prepare: () => {
          const orders = createOrders(ORDERS);
          const source = createInMemoryDataSource(orders);
          const runtime = createGridRuntime({ schema: ordersSchema, dataSource: source, detailsExpandedByDefault: true });
          const withOneChanged = orders.map((order, index) => (index === ORDERS >> 1 ? { ...order, values: { customer: "Contoso" } } : order));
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
const DROPPED = Math.min(10_000, ROWS >> 1);

/** A grid of the flat rows from an in-memory source, the cursor pressed onto the middle row's total when `hasCursor`, and a refresh that drops that row and the `DROPPED - 1` after it. */
function prepareDroppingRefresh(hasCursor: boolean): Prepared {
  const rows = createFlatRows();
  const source = createInMemoryDataSource(rows);
  const runtime = createGridRuntime({ schema: flatSchema, dataSource: source, detailsExpandedByDefault: false });
  const middle = ROWS >> 1;
  if (hasCursor) {
    const { id } = ListedRows.refsBetween(runtime.read(topics.rowSequence(LevelPath.root(flatSchema.rootLevel)))!, middle, middle + 1)[0]!;
    runtime.dispatch({ do: "press", at: { rowId: id, colId: "total" } });
  }
  const without = [...rows.slice(0, middle), ...rows.slice(middle + DROPPED)];
  return { run: () => source.replaceRows(without), dispose: () => runtime.dispose() };
}

const CURSOR: readonly Scenario[] = [
  {
    // Placing the cursor is bounded whatever the rows; when its row leaves, the landing reads only the rows that left next to it.
    name: `The cursor at ${formatCount(ROWS)} rows`,
    cases: [
      {
        label: "placed by a press",
        status: "measured",
        prepare: () => {
          const runtime = createGridRuntime({ schema: flatSchema, dataSource: createInMemoryDataSource(createFlatRows()), detailsExpandedByDefault: false });
          const { id } = ListedRows.refsBetween(runtime.read(topics.rowSequence(LevelPath.root(flatSchema.rootLevel)))!, ROWS >> 1, (ROWS >> 1) + 1)[0]!;
          return { run: () => void runtime.dispatch({ do: "press", at: { rowId: id, colId: "total" } }), dispose: () => runtime.dispose() };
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
  for (let index = 0; index < RUNS; index++) {
    const prepared = prepare();
    const began = performance.now();
    prepared.run();
    times.push(performance.now() - began);
    prepared.dispose();
    // Ends the job, which a promise alone does not: what a `WeakRef` was made of or read from
    // lives until its job ends, and the in-memory source holds each table by one. Without this, every run's rows stay.
    await new Promise((resolve) => setImmediate(resolve));
  }
  times.sort((a, b) => a - b);
  return times[RUNS >> 1]!;
}

// ============================================================================
// Heap
// ============================================================================

/** What a grid holds after its step: the heap used while it is live, less the heap once it is disposed, each after a full collection. The data source's own rows are held in both, so they are left out. */
const HEAP_CASES: readonly { readonly label: string; readonly prepare: () => Prepared }[] = [
  ["load, every order collapsed", false, false],
  ["load, every order expanded", true, false],
  ["load with every order expanded, then collapse all", true, true],
].map(([label, expanded, collapseAll]) => ({
  label: label as string,
  prepare: () => {
    let runtime: GridRuntime | undefined;
    const source = createInMemoryDataSource(createOrders(ORDERS));
    return {
      run: () => {
        runtime = createGridRuntime({ schema: ordersSchema, dataSource: source, detailsExpandedByDefault: expanded as boolean });
        if (collapseAll) runtime.dispatch({ do: "setAllDetailsExpanded", path: null, expanded: false });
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
  prepared.run();
  const live = await settled();
  prepared.dispose();
  return (live - (await settled())) / 2 ** 20;
}

const figures: Figure[] = [];
for (const { name, cases } of [...SECTION_17, ...ORDERS_AND_LINES, ...CURSOR]) {
  if (ONLY !== undefined && !name.includes(ONLY)) continue;
  for (const each of cases) figures.push({ scenario: name, case: each, medianMs: each.status === "waits" ? null : await measure(each.prepare) });
}

const heapFigures: { readonly label: string; readonly heldMb: number }[] = [];
if (ONLY === undefined) for (const { label, prepare } of HEAP_CASES) heapFigures.push({ label, heldMb: await heapHeldBy(prepare) });

if (AS_JSON) {
  const asJson = figures.map(({ scenario, case: each, medianMs }) => ({
    scenario,
    case: each.label,
    status: each.status,
    ...(each.status === "partial" && { part: each.part }),
    ...(each.status === "waits" && { arc: each.arc }),
    medianMs,
  }));
  console.log(JSON.stringify({ rowCount: ROWS, detailLevelCount: DETAIL_LEVELS, orderCount: ORDERS, lineCount: LINES, runCount: RUNS, figures: asJson, heap: heapFigures }, null, 2));
} else {
  console.log(`${formatCount(ROWS)} rows, ${formatCount(DETAIL_LEVELS)} detail levels, ${formatCount(ORDERS)} orders of ${LINES} lines; median of ${RUNS} runs`);
  for (const { scenario, case: each, medianMs } of figures) {
    const what = `${scenario}: ${each.label}`.padEnd(100);
    const figure = medianMs === null ? "".padStart(11) : `${medianMs.toFixed(2).padStart(8)} ms`;
    const note = each.status === "waits" ? `waits for arc ${each.arc}` : each.status === "partial" ? `partial: ${each.part}` : "";
    console.log(`${what} ${figure}  ${note}`.trimEnd());
  }
  if (heapFigures.length > 0) console.log(`Heap held by the grid, ${formatCount(ORDERS)} orders of ${LINES} lines, the data source left out:`);
  for (const { label, heldMb } of heapFigures) console.log(`${label.padEnd(100)} ${heldMb.toFixed(1).padStart(8)} MB`);
}
