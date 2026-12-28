import { createInMemoryDataSource } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import { LevelPath, type RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createGridRuntime } from "../src/shell";

// What one level of very many rows costs, with a window of them watched as a
// renderer that mounts only those in view would. Run `pnpm bench:rows` in `packages/core`.
const ROW_COUNT = Number(process.env.BENCH_ROWS ?? 1_000_000);
const WINDOW = 60;
const UPDATE_COUNT = 101;

const schema = { rootLevelName: "orders", levels: { orders: { columns: [{ id: "total" }], childLevels: [] } } };
const createRows = (rowCount: number): readonly RowNode[] =>
  Array.from({ length: rowCount }, (_, i) => ({ rowKey: `o${i}`, levelName: "orders", values: { total: i } }));

const print = (what: string, milliseconds: number) =>
  console.log(`${what.padEnd(52)} ${milliseconds.toFixed(3).padStart(10)} ms`);
function measureMedian(runCount: number, run: (index: number) => void): number {
  const taken = Array.from({ length: runCount }, (_, index) => {
    const began = performance.now();
    run(index);
    return performance.now() - began;
  });
  return taken.sort((a, b) => a - b)[runCount >> 1];
}

for (const rowCount of [100_000, 1_000_000]) {
  print(`read every row reference of ${rowCount} rows`, measureReadOfEveryReference(rowCount));
}

const rows = createRows(ROW_COUNT);
console.log(`${ROW_COUNT} rows; median of ${UPDATE_COUNT} updates`);
const heapBefore = heapUsed();
const began = performance.now();
const source = createInMemoryDataSource(rows);
const runtime = createGridRuntime({ schema, dataSource: source, areDetailsExpandedByDefault: false });
print("load", performance.now() - began);
if (heapBefore !== null)
  console.log(
    `${"memory added to the host's rows".padEnd(52)} ${((heapUsed()! - heapBefore) / 1e6).toFixed(0).padStart(10)} MB`,
  );

const rootPath = LevelPath.root(schema.rootLevelName);
const references = () =>
  ListedRows.referencesBetween(runtime.read(topics.rowSequence(rootPath))!, ROW_COUNT >> 1, (ROW_COUNT >> 1) + WINDOW);
let wokenCount = 0;
runtime.subscribe(topics.rowSequence(rootPath), () => wokenCount++);
for (const reference of references()) {
  runtime.subscribe(topics.row(reference!.id), () => wokenCount++);
  runtime.subscribe(topics.cell(reference!.id, "total"), () => wokenCount++);
}
const createNode = (index: number, total: number): RowNode => ({
  rowKey: `o${index}`,
  levelName: "orders",
  values: { total },
});
const path = LevelPath.root("orders");

print(
  "read the window",
  measureMedian(UPDATE_COUNT, () => void references()),
);
print(
  "update one row in view",
  measureMedian(UPDATE_COUNT, (i) =>
    source.updateRows(path, [{ kind: "replace", node: createNode((ROW_COUNT >> 1) + (i % WINDOW), -i) }]),
  ),
);
print(
  "update one row out of view",
  measureMedian(UPDATE_COUNT, (i) => source.updateRows(path, [{ kind: "replace", node: createNode(i * 7, -i) }])),
);
print(
  "paste over 1,000 rows",
  measureMedian(11, (i) =>
    source.updateRows(
      path,
      Array.from(
        { length: 1000 },
        (_, at) => ({ kind: "replace", node: createNode(Math.floor((at * ROW_COUNT) / 1000), -i) }) as const,
      ),
    ),
  ),
);
print(
  "insert one row",
  measureMedian(11, (i) =>
    source.updateRows(path, [{ kind: "insert", node: createNode(ROW_COUNT + i, 0), beforeRowKey: "o5" }]),
  ),
);
print(
  "remove one row",
  measureMedian(11, (i) => source.updateRows(path, [{ kind: "remove", rowKey: `o${ROW_COUNT + i}` }])),
);
print(
  "replace every row, one of them changed",
  measureMedian(5, (i) => source.replaceRows(rows.map((row, at) => (at === 9 + i ? createNode(at, -1) : row)))),
);
console.log(`subscribers woken: ${wokenCount}`);

/** The median time to read the reference of every row of a level of `rowCount` rows. The load is not in it. */
function measureReadOfEveryReference(rowCount: number): number {
  const dataSource = createInMemoryDataSource(createRows(rowCount));
  const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: false });
  const sequence = runtime.read(topics.rowSequence(LevelPath.root(schema.rootLevelName)))!;
  const { gc } = globalThis as { gc?: () => void };
  const taken = Array.from({ length: 21 }, () => {
    // Collect what the run before left, so that no run pays for another's garbage.
    gc?.();
    const began = performance.now();
    const references = ListedRows.referencesBetween(sequence, 0, rowCount);
    const milliseconds = performance.now() - began;
    if (references.length !== rowCount) throw new Error(`read ${references.length} references of ${rowCount} rows`);
    return milliseconds;
  });
  runtime.dispose();
  return taken.sort((a, b) => a - b)[taken.length >> 1];
}

function heapUsed(): number | null {
  const { gc } = globalThis as { gc?: () => void };
  if (!gc) return null;
  gc();
  return process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
}
