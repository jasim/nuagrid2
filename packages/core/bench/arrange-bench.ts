import { NodeArrangement, NodeTable, type ArrangementRule, type NodeTableResult } from "../src/core/node-table";
import type { NodeUpdate, RowNode } from "../src/core/shared";

// What sorting and filtering a level costs, and keeping it sorted as rows change.
// Run `pnpm bench:arrange` in `packages/core`.
const SIZES = (process.env.BENCH_ROWS ?? "10000,100000,1000000").split(",").map(Number);

const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const scrambled = (i: number) => (Math.imul(i + 1, 2654435761) >>> 0) % 1_000_003;
const node = (i: number, total = scrambled(i)): RowNode => ({
  rowKey: `o${i}`,
  levelName: "orders",
  values: { total, name: `Customer ${scrambled(i)}` },
});
const collator = new Intl.Collator();
const totalOf = (each: RowNode) => each.values.total as number;
const nameOf = (each: RowNode) => each.values.name as string;

const rules = {
  "sort by a number": { compare: (a, b) => totalOf(a) - totalOf(b) },
  "sort by text, with a collator": { compare: (a, b) => collator.compare(nameOf(a), nameOf(b)) },
  "filter to half": { isIncluded: (each) => totalOf(each) % 2 === 0 },
} satisfies Record<string, ArrangementRule>;

function medianOf(times: number, run: (index: number) => void): number {
  const taken = Array.from({ length: times }, (_, index) => {
    const began = performance.now();
    run(index);
    return performance.now() - began;
  });
  return taken.sort((a, b) => a - b)[times >> 1];
}

for (const size of SIZES) {
  const print = (what: string, ms: number) =>
    console.log(`${String(size).padStart(8)}  ${what.padEnd(52)} ${ms.toFixed(3).padStart(10)} ms`);
  const base = tableOf(NodeTable.create(Array.from({ length: size }, (_, i) => node(i))));
  for (const [what, rule] of Object.entries(rules))
    print(
      what,
      medianOf(size > 100_000 ? 3 : 9, () => void NodeArrangement.arrange(base, rule)),
    );

  const rule = rules["sort by a number"];
  /** Each update goes on from the last, and the rows are then read as a screen would. */
  const keepingSorted = (
    what: string,
    follow: typeof NodeArrangement.rearrange,
    updatesAt: (index: number) => readonly NodeUpdate[],
    times = 31,
  ) => {
    let table = base;
    let arrangement = NodeArrangement.arrange(base, rule);
    NodeTable.positionOf(arrangement, "o1");
    const tables = Array.from(
      { length: times },
      (_, index) => (table = tableOf(NodeTable.update(table, updatesAt(index)))),
    );
    print(
      what,
      medianOf(times, (index) => {
        arrangement = follow(arrangement, tables[index]);
        for (let position = 0; position < 60; position++)
          NodeTable.positionOf(arrangement, NodeTable.at(arrangement, (size >> 1) + position)!.rowKey);
      }),
    );
  };
  const at = (index: number) => (index * 7919) % size;
  keepingSorted("a row changes and holds its place", NodeArrangement.withTableHoldingPlace, (i) => [
    { kind: "replace", node: node(at(i), scrambled(i * 31)) },
  ]);
  keepingSorted("a row changes and stays where it is", NodeArrangement.rearrange, (i) => [
    { kind: "replace", node: node(at(i)) },
  ]);
  keepingSorted("a row changes and moves", NodeArrangement.rearrange, (i) => [
    { kind: "replace", node: node(at(i), scrambled(i * 31)) },
  ]);
  keepingSorted("a row is inserted", NodeArrangement.rearrange, (i) => [
    { kind: "insert", node: node(size + i), beforeRowKey: "o5" },
  ]);
  keepingSorted(
    "1,000 rows change and move",
    NodeArrangement.rearrange,
    (i) =>
      Array.from(
        { length: 1000 },
        (_, n) => ({ kind: "replace", node: node((n * 9 + i) % size, scrambled(n + i * 977)) }) as const,
      ),
    9,
  );
}
