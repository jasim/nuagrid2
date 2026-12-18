import { arrange, createNodeTable, nodeAt, positionOf, rearrange, updateNodes, withTableHoldingPlace, type ArrangementRule, type NodeTable, type NodeTableResult } from "../src/core/node-table";
import type { NodeUpdate, TreeNode } from "../src/core/shared";

// What sorting and filtering a level costs, and keeping it sorted as rows change.
// Run `pnpm bench:arrange` in `packages/core`.
const SIZES = (process.env.BENCH_ROWS ?? "10000,100000,1000000").split(",").map(Number);

const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const scrambled = (i: number) => (Math.imul(i + 1, 2654435761) >>> 0) % 1_000_003;
const node = (i: number, total = scrambled(i)): TreeNode => ({ rowKey: `o${i}`, levelName: "orders", values: { total, name: `Customer ${scrambled(i)}` } });
const collator = new Intl.Collator();
const totalOf = (each: TreeNode) => each.values.total as number;
const nameOf = (each: TreeNode) => each.values.name as string;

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
  const print = (what: string, ms: number) => console.log(`${String(size).padStart(8)}  ${what.padEnd(52)} ${ms.toFixed(3).padStart(10)} ms`);
  const base = tableOf(createNodeTable(Array.from({ length: size }, (_, i) => node(i))));
  for (const [what, rule] of Object.entries(rules)) print(what, medianOf(size > 100_000 ? 3 : 9, () => void arrange(base, rule)));

  const rule = rules["sort by a number"];
  /** Each update goes on from the last, and the rows are then read as a screen would. */
  const keepingSorted = (what: string, follow: typeof rearrange, updatesAt: (index: number) => readonly NodeUpdate[], times = 31) => {
    let table = base;
    let arrangement = arrange(base, rule);
    positionOf(arrangement, "o1");
    const tables = Array.from({ length: times }, (_, index) => (table = tableOf(updateNodes(table, updatesAt(index)))));
    print(what, medianOf(times, (index) => {
      arrangement = follow(arrangement, tables[index]);
      for (let position = 0; position < 60; position++) positionOf(arrangement, nodeAt(arrangement, (size >> 1) + position)!.rowKey);
    }));
  };
  const at = (index: number) => (index * 7919) % size;
  keepingSorted("a row changes and holds its place", withTableHoldingPlace, (i) => [{ do: "replace", node: node(at(i), scrambled(i * 31)) }]);
  keepingSorted("a row changes and stays where it is", rearrange, (i) => [{ do: "replace", node: node(at(i)) }]);
  keepingSorted("a row changes and moves", rearrange, (i) => [{ do: "replace", node: node(at(i), scrambled(i * 31)) }]);
  keepingSorted("a row is inserted", rearrange, (i) => [{ do: "insert", node: node(size + i), beforeRowKey: "o5" }]);
  keepingSorted("1,000 rows change and move", rearrange, (i) => Array.from({ length: 1000 }, (_, n) => ({ do: "replace", node: node((n * 9 + i) % size, scrambled(n + i * 977)) }) as const), 9);
}
