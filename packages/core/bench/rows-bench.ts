import { createInMemoryDataSource } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import { LevelPath, type RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createGridRuntime } from "../src/shell";

// What one level of very many rows costs, with a window of them watched as a
// renderer that draws only those in view would. Run `pnpm bench:rows` in `packages/core`.
const ROWS = Number(process.env.BENCH_ROWS ?? 1_000_000);
const WINDOW = 60;
const UPDATES = 101;

const schema = { rootLevelName: "orders", levels: { orders: { columns: [{ id: "total" }], childLevels: [] } } };
const rows = Array.from({ length: ROWS }, (_, i): RowNode => ({
  rowKey: `o${i}`,
  levelName: "orders",
  values: { total: i },
}));

const print = (what: string, ms: number) => console.log(`${what.padEnd(52)} ${ms.toFixed(3).padStart(10)} ms`);
function medianOf(times: number, run: (index: number) => void): number {
  const taken = Array.from({ length: times }, (_, index) => {
    const began = performance.now();
    run(index);
    return performance.now() - began;
  });
  return taken.sort((a, b) => a - b)[times >> 1];
}

console.log(`${ROWS} rows; median of ${UPDATES} updates`);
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
  ListedRows.referencesBetween(runtime.read(topics.rowSequence(rootPath))!, ROWS >> 1, (ROWS >> 1) + WINDOW);
let woken = 0;
runtime.subscribe(topics.rowSequence(rootPath), () => woken++);
for (const reference of references()) {
  runtime.subscribe(topics.row(reference!.id), () => woken++);
  runtime.subscribe(topics.cell(reference!.id, "total"), () => woken++);
}
const node = (index: number, total: number): RowNode => ({
  rowKey: `o${index}`,
  levelName: "orders",
  values: { total },
});
const path = LevelPath.root("orders");

print(
  "read the window",
  medianOf(UPDATES, () => void references()),
);
print(
  "update one row in view",
  medianOf(UPDATES, (i) => source.updateRows(path, [{ kind: "replace", node: node((ROWS >> 1) + (i % WINDOW), -i) }])),
);
print(
  "update one row out of view",
  medianOf(UPDATES, (i) => source.updateRows(path, [{ kind: "replace", node: node(i * 7, -i) }])),
);
print(
  "paste over 1,000 rows",
  medianOf(11, (i) =>
    source.updateRows(
      path,
      Array.from(
        { length: 1000 },
        (_, at) => ({ kind: "replace", node: node(Math.floor((at * ROWS) / 1000), -i) }) as const,
      ),
    ),
  ),
);
print(
  "insert one row",
  medianOf(11, (i) => source.updateRows(path, [{ kind: "insert", node: node(ROWS + i, 0), beforeRowKey: "o5" }])),
);
print(
  "remove one row",
  medianOf(11, (i) => source.updateRows(path, [{ kind: "remove", rowKey: `o${ROWS + i}` }])),
);
print(
  "replace every row, one of them changed",
  medianOf(5, (i) => source.replaceRows(rows.map((row, at) => (at === 9 + i ? node(at, -1) : row)))),
);
console.log(`subscribers woken: ${woken}`);

function heapUsed(): number | null {
  const { gc } = globalThis as { gc?: () => void };
  if (!gc) return null;
  gc();
  return process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
}
