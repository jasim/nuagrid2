import { createInMemoryDataSource } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import type { RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createGridRuntime } from "../src/shell";

// What a grid does most, over rows in memory: load, expand and collapse a row,
// and take new rows. Run `pnpm bench` from the repository root.
const ORDERS = Number(process.env.BENCH_ORDERS ?? 10_000);
const LINES = Number(process.env.BENCH_LINES ?? 10);
const RUNS = Number(process.env.BENCH_RUNS ?? 15);

const schema = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};

function createOrders(): RowNode[] {
  return Array.from({ length: ORDERS }, (_, order) => ({
    rowKey: `o${order}`,
    levelName: "orders",
    values: { customer: `Customer ${order}` },
    childLevels: {
      lines: Array.from({ length: LINES }, (_, line) => ({
        rowKey: `l${line}`,
        levelName: "lines",
        values: { sku: `SKU-${line}` },
      })),
    },
  }));
}

/** Prints the median time of `run`, each time on a grid of its own. */
function measure(what: string, defaultDetailsExpanded: "all" | "none", run?: (grid: ReturnType<typeof start>) => void): void {
  const times: number[] = [];
  for (let index = 0; index < RUNS; index++) {
    const rows = createOrders();
    const began = performance.now();
    const grid = start(rows, defaultDetailsExpanded);
    const loaded = performance.now();
    run?.(grid);
    times.push(run ? performance.now() - loaded : loaded - began);
    grid.runtime.dispose();
  }
  times.sort((a, b) => a - b);
  console.log(`${what.padEnd(58)} ${times[RUNS >> 1].toFixed(2).padStart(8)} ms`);
}

function start(rows: readonly RowNode[], defaultDetailsExpanded: "all" | "none") {
  const source = createInMemoryDataSource(rows);
  const runtime = createGridRuntime({ schema, dataSource: source, defaultDetailsExpanded });
  const { rootLevelId } = runtime.read(topics.grid());
  return { rows, source, runtime, rootLevelId };
}

function toggle({ runtime, rootLevelId }: ReturnType<typeof start>, expanded: boolean): void {
  const { id } = ListedRows.refsBetween(runtime.read(topics.rowSequence(rootLevelId))!, ORDERS >> 1, (ORDERS >> 1) + 1)[0]!;
  runtime.dispatch({ do: "setDetailsExpanded", levelId: rootLevelId, rowId: id, expanded });
}

console.log(`${ORDERS} orders of ${LINES} lines; median of ${RUNS} runs`);
measure("load, every order expanded", "all");
measure("load, every order collapsed", "none");
measure("collapse one order of many that are expanded", "all", (grid) => toggle(grid, false));
measure("expand one order of many that are collapsed", "none", (grid) => toggle(grid, true));
measure("the same rows in a new list, every order expanded", "all", ({ source, rows }) => source.replaceRows([...rows]));
measure("one order changed, every order expanded", "all", ({ source, rows }) =>
  source.replaceRows(rows.map((row, index) => (index === ORDERS >> 1 ? { ...row, values: { customer: "Contoso" } } : row))),
);
