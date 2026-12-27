import { createInMemoryDataSource } from "../src/core/data-source";
import { ListedRows } from "../src/core/listed-rows";
import { LevelPath, RowId, type RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createGridRuntime } from "../src/shell";

// What about a million rows cost the core when they are flat, wide or nested, with every level
// open and one screen of rows watched as a renderer would. Run `pnpm bench:shapes`.
// One shape: `pnpm bench:shapes 100000 9 0 8`, which is orders, lines under each, lots under
// each line, and columns. `pnpm bench:shapes:profile` takes the same and writes a CPU profile to open in
// Chrome's Performance panel. The process's memory counts what earlier shapes left behind: ask for one shape to see its own.
type Shape = {
  readonly orderCount: number;
  readonly lineCount: number;
  readonly lotCount: number;
  readonly columnCount: number;
};

const SHAPES: readonly Shape[] = [
  { orderCount: 1_000_000, lineCount: 0, lotCount: 0, columnCount: 8 },
  { orderCount: 100_000, lineCount: 0, lotCount: 0, columnCount: 500 },
  { orderCount: 1_000, lineCount: 1_000, lotCount: 0, columnCount: 8 },
  { orderCount: 100_000, lineCount: 9, lotCount: 0, columnCount: 8 },
  { orderCount: 10_000, lineCount: 10, lotCount: 9, columnCount: 8 },
];
const WATCHED_ROW_COUNT = 60;
const PAGE_ROW_COUNT = 40;

const sizes = process.argv.slice(2).map(Number);
if (sizes.length === 0) SHAPES.forEach(measure);
else if (sizes.length === 4 && sizes.every((size) => Number.isInteger(size) && size >= 0) && sizes[0] && sizes[3])
  measure({ orderCount: sizes[0], lineCount: sizes[1], lotCount: sizes[2], columnCount: sizes[3] });
else throw new Error("Expected four whole numbers: orders, lines, lots and columns");

function measure(shape: Shape): void {
  const { orderCount, lineCount, lotCount, columnCount } = shape;
  const linesInAll = orderCount * lineCount;
  const lotsInAll = linesInAll * lotCount;
  const rowCount = orderCount + linesInAll + lotsInAll;
  const openLevelCount = 1 + (lineCount && orderCount) + (lotCount && linesInAll);
  console.log(
    `\n${formatCount(rowCount)} rows of ${formatCount(columnCount)} columns: ${formatCount(orderCount)} orders` +
      `${lineCount ? `, ${formatCount(lineCount)} lines each` : ""}${lotCount ? `, ${formatCount(lotCount)} lots a line` : ""}` +
      `; ${formatCount(openLevelCount)} open levels`,
  );

  const heapAtStart = heapUsed();
  const rows = createRows(shape);
  const heapWithRows = heapUsed();
  const levelNames = ["orders", ...(lineCount ? ["lines"] : []), ...(lineCount && lotCount ? ["lots"] : [])];
  const colIds = Array.from({ length: columnCount }, (_, index) => `c${index}`);
  const schema = {
    rootLevelName: "orders",
    levels: Object.fromEntries(
      levelNames.map((name, depth) => [
        name,
        { columns: colIds.map((id) => ({ id })), childLevels: levelNames.slice(depth + 1, depth + 2) },
      ]),
    ),
  };

  const began = performance.now();
  const runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource(rows),
    areDetailsExpandedByDefault: true,
  });
  printTime("load, every level open", performance.now() - began);

  // The middle level of the deepest kind, and a screen of rows in its middle.
  const root = LevelPath.root("orders");
  let path = root;
  if (lineCount) path = LevelPath.child(path, `r${orderCount >> 1}`, "lines");
  if (lineCount && lotCount) path = LevelPath.child(path, `r${lineCount >> 1}`, "lots");
  const sequence = runtime.read(topics.rowSequence(path))!;
  const watchedCount = Math.min(WATCHED_ROW_COUNT, ListedRows.count(sequence));
  const firstWatched = (ListedRows.count(sequence) - watchedCount) >> 1;
  for (const { id } of ListedRows.referencesBetween(sequence, firstWatched, firstWatched + watchedCount)) {
    runtime.subscribe(topics.row(id), () => {});
    for (const colId of colIds) runtime.subscribe(topics.cell(id, colId), () => {});
  }

  const press = (key: string, hasControl = false) =>
    runtime.dispatch({
      do: "pressKey",
      key,
      hasShift: false,
      hasControl,
      hasAlt: false,
      hasMeta: false,
      pressedOn: "cursor",
      pageRowCount: PAGE_ROW_COUNT,
    });
  runtime.dispatch({
    do: "press",
    rowId: RowId.createForEntity(path, `r${firstWatched}`),
    colId: "c0",
    isDouble: false,
  });
  printTime(
    "arrow down",
    measureMedian(101, () => press("ArrowDown")),
  );
  printTime(
    "go to the last row, or the first",
    measureMedian(21, (index) => press(index % 2 ? "Home" : "End", true)),
  );
  printTime(
    "write one cell, and save it",
    measureMedian(51, (index) => {
      const rowKey = `r${firstWatched + (index % watchedCount)}`;
      const reply = runtime.writeCells(path, [{ rowKey, colId: "c0", value: `new ${index}` }]);
      if (!reply.ok) throw new Error(`The write was refused: ${reply.refusal.why}`);
    }),
  );
  if (lineCount) {
    const rowId = RowId.createForEntity(root, `r${orderCount >> 1}`);
    printTime(
      "expand or collapse one order",
      measureMedian(21, (index) => runtime.dispatch({ do: "setDetailsExpanded", rowId, isExpanded: index % 2 === 1 })),
    );
    const setAll = (areExpanded: boolean) => () =>
      runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded });
    printTime("collapse all", measureMedian(1, setAll(false)));
    printTime("expand all", measureMedian(1, setAll(true)));
  }

  if (heapAtStart !== null && heapWithRows !== null) {
    printMemory("memory: the host's rows", heapWithRows - heapAtStart);
    printMemory("memory: the grid, added to them", heapUsed()! - heapWithRows);
  }
  printMemory("memory: the whole process now", process.memoryUsage().rss);
  runtime.dispose();
}

function createRows({ orderCount, lineCount, lotCount, columnCount }: Shape): RowNode[] {
  const createLevel = (
    levelName: string,
    rowCount: number,
    below?: () => NonNullable<RowNode["childLevels"]>,
  ): RowNode[] =>
    Array.from({ length: rowCount }, (_, index) => ({
      rowKey: `r${index}`,
      levelName,
      values: Object.fromEntries(Array.from({ length: columnCount }, (_, column) => [`c${column}`, index + column])),
      ...(below && { childLevels: below() }),
    }));
  const lotsBelow = lotCount ? () => ({ lots: createLevel("lots", lotCount) }) : undefined;
  const linesBelow = lineCount ? () => ({ lines: createLevel("lines", lineCount, lotsBelow) }) : undefined;
  return createLevel("orders", orderCount, linesBelow);
}

function measureMedian(runCount: number, run: (index: number) => void): number {
  const taken = Array.from({ length: runCount }, (_, index) => {
    const began = performance.now();
    run(index);
    return performance.now() - began;
  });
  return taken.sort((a, b) => a - b)[runCount >> 1];
}

function formatCount(size: number): string {
  return size.toLocaleString("en-US");
}

function printTime(what: string, milliseconds: number): void {
  console.log(`  ${what.padEnd(40)} ${milliseconds.toFixed(3).padStart(10)} ms`);
}

function printMemory(what: string, bytes: number): void {
  console.log(`  ${what.padEnd(40)} ${(bytes / 1e6).toFixed(0).padStart(10)} MB`);
}

/** What is reachable now, or null when Node was not started with `--expose-gc`. */
function heapUsed(): number | null {
  const { gc } = globalThis as { gc?: () => void };
  if (!gc) return null;
  gc();
  const { heapUsed: heap, arrayBuffers } = process.memoryUsage();
  return heap + arrayBuffers;
}
