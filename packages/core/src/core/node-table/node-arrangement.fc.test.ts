import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NodeUpdate, RowKey, TreeNode } from "../shared";
import {
  arrange,
  createNodeTable,
  nodeAt,
  nodeCount,
  nodeTableChange,
  positionOf,
  rearrange,
  scanNodes,
  updateNodes,
  withTableHoldingPlace,
  type ArrangementRule,
  type NodeArrangement,
  type NodeTable,
} from "./index";

// The judge of every answer is a plain array, filtered and sorted from the start each time.

const keys: readonly RowKey[] = [..."abcdefghijkl"];
const key = fc.constantFrom(...keys);
const nodeOf = (rowKey: RowKey, value: number, kind?: "summary"): TreeNode => ({ rowKey, kind, levelName: "orders", values: { value } });
const kinds = [undefined, undefined, undefined, undefined, "summary"] as const;
// The same few objects come up again and again, as a host's do when it moves a row or puts one back.
const node = fc.constantFrom(...keys.flatMap((rowKey) => [0, 1, 2, 3, 4, 5].map((value, i) => nodeOf(rowKey, value, kinds[(i + rowKey.charCodeAt(0)) % 5]))));
const nodeList = fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey });

const valueOf = (each: TreeNode) => each.values.value as number;
const rule: fc.Arbitrary<ArrangementRule> = fc.record({ atLeast: fc.option(fc.nat(4)), direction: fc.constantFrom(0, 1, -1) }).map(({ atLeast, direction }) => ({
  ...(atLeast === null ? {} : { isIncluded: (each: TreeNode) => valueOf(each) >= atLeast }),
  ...(direction === 0 ? {} : { compare: (a: TreeNode, b: TreeNode) => direction * (valueOf(a) - valueOf(b)) }),
}));

function arranged(nodes: readonly TreeNode[], { isIncluded = () => true, compare }: ArrangementRule): readonly TreeNode[] {
  const isSummary = (each: TreeNode) => each.kind === "summary";
  const included = nodes.filter((each) => isSummary(each) || isIncluded(each));
  if (!compare) return included;
  const firstOther = nodes.findIndex((each) => !isSummary(each));
  const top = nodes.slice(0, firstOther === -1 ? nodes.length : firstOther);
  return [...top, ...included.filter((each) => !isSummary(each)).sort(compare), ...included.filter((each) => isSummary(each) && !top.includes(each))];
}

const updateOf = (rowKey: fc.Arbitrary<RowKey>, node: fc.Arbitrary<TreeNode>): fc.Arbitrary<NodeUpdate> =>
  fc.oneof(
    { weight: 4, arbitrary: fc.record({ do: fc.constant("replace" as const), node }) },
    { weight: 2, arbitrary: fc.record({ do: fc.constant("insert" as const), node, beforeRowKey: rowKey }, { requiredKeys: ["do", "node"] }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("remove" as const), rowKey }) },
  );

const tableOf = (nodes: readonly TreeNode[], previous?: NodeTable): NodeTable => {
  const made = createNodeTable(nodes, { previous });
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const nodesIn = (from: NodeTable | NodeArrangement) => Array.from({ length: nodeCount(from) }, (_, position) => nodeAt(from, position)!);

function expectShows(arrangement: NodeArrangement, expected: readonly TreeNode[]): void {
  const included = nodesIn(arrangement);
  expect(included.map((each) => each.rowKey)).toEqual(expected.map((each) => each.rowKey));
  expect(included.every((each, position) => each === expected[position])).toBe(true);
  for (const rowKey of keys) expect(positionOf(arrangement, rowKey)).toBe(expected.findIndex((each) => each.rowKey === rowKey));
  const scanned: TreeNode[] = [];
  scanNodes(arrangement, (batch) => void scanned.push(...batch));
  expect(scanned).toEqual(expected);
}

/** `nodes`, with each row as it was last placed if only its values changed since. */
function heldIn(nodes: readonly TreeNode[], nodesBefore: readonly TreeNode[], nodesAsPlacedBefore: readonly TreeNode[]): readonly TreeNode[] {
  return nodes.map((each) => {
    const at = nodesBefore.findIndex(({ rowKey }) => rowKey === each.rowKey);
    return at !== -1 && nodesBefore[at].kind === each.kind ? nodesAsPlacedBefore[at] : each;
  });
}
const inOrderOf = (nodes: readonly TreeNode[], placed: readonly TreeNode[]) =>
  placed.map(({ rowKey }) => nodes.find((each) => each.rowKey === rowKey)!);

const placeOf = ({ rowKey, kind = "record" }: TreeNode) => `${rowKey} ${kind}`;

type Version = { table: NodeTable; nodes: readonly TreeNode[] };
type Sample = Version & { arrangement: NodeArrangement; rule: ArrangementRule; nodesAsPlaced: readonly TreeNode[] };

describe("an arrangement", () => {
  it("shows what filtering and sorting an array would, through any updates, whether rows hold their places or not", () => {
    // Every step starts from any version of the table and any arrangement, so that they may have nothing but an ancestor in common.
    const step = fc.record({
      anyVersion: fc.nat(),
      anySample: fc.nat(),
      change: fc.oneof(
        { weight: 6, arbitrary: fc.array(updateOf(key, node), { minLength: 1, maxLength: 4 }) },
        { weight: 1, arbitrary: fc.constant("sent again" as const) },
        { weight: 1, arbitrary: fc.constant("none" as const) },
      ),
      holds: fc.boolean(),
    });
    fc.assert(
      fc.property(nodeList, fc.array(rule, { minLength: 1, maxLength: 3 }), fc.array(step, { maxLength: 14 }), (initial, rules, steps) => {
        const versions: Version[] = [{ table: tableOf(initial), nodes: initial }];
        const samples: Sample[] = rules.map((each) => ({ ...versions[0], rule: each, nodesAsPlaced: initial, arrangement: arrange(versions[0].table, each) }));

        for (const { anyVersion, anySample, change, holds } of steps) {
          const from = versions[anyVersion % versions.length];
          let next = from;
          if (change === "sent again") {
            const nodes = from.nodes.map((each) => ({ ...each }));
            next = { table: tableOf(nodes), nodes };
          } else if (change !== "none") {
            const made = updateNodes(from.table, change);
            if (!made.ok) continue;
            next = { table: made.table, nodes: nodesIn(made.table) };
          }
          versions.push(next);

          const before = samples[anySample % samples.length];
          const nodesAsPlaced = holds ? heldIn(next.nodes, before.nodes, before.nodesAsPlaced) : next.nodes;
          const arrangement = (holds ? withTableHoldingPlace : rearrange)(before.arrangement, next.table);
          samples.push({ ...next, rule: before.rule, nodesAsPlaced, arrangement });
        }

        const expected = samples.map(({ nodes, nodesAsPlaced, rule: by }) => inOrderOf(nodes, arranged(nodesAsPlaced, by)));
        samples.forEach(({ arrangement }, index) => expectShows(arrangement, expected[index]));
        samples.forEach((before, i) =>
          samples.forEach((after, j) => {
            const isInPlace = expected[i].map(placeOf).join() === expected[j].map(placeOf).join();
            const positions = expected[j].flatMap((each, position) => (each === expected[i][position] ? [] : [position]));
            expect(nodeTableChange(before.arrangement, after.arrangement)).toEqual(
              !isInPlace ? { kind: "order" } : positions.length === 0 ? null : { kind: "values", positions },
            );
          }),
        );
      }),
      { numRuns: 3000 },
    );
  });

  it("places the rows that changed among thousands as sorting them all would", () => {
    const rowKey = fc.nat(3000).map((i) => `${i}`);
    const manyNode = fc.record({ rowKey, value: fc.nat(100), kind: fc.constantFrom(...kinds) }).map((each) => nodeOf(each.rowKey, each.value, each.kind));
    const many = Array.from({ length: 3000 }, (_, i) => nodeOf(`${i}`, (i * 7919) % 101));
    const base = tableOf(many);
    fc.assert(
      fc.property(rule, fc.array(fc.tuple(updateOf(rowKey, manyNode), fc.boolean()), { maxLength: 30 }), (by, updates) => {
        let table = base;
        let nodes: readonly TreeNode[] = many;
        let nodesAsPlaced: readonly TreeNode[] = many;
        let arrangement = arrange(base, by);
        for (const [update, holds] of updates) {
          const made = updateNodes(table, [update]);
          if (!made.ok) continue;
          const before = nodes;
          [table, nodes] = [made.table, nodesIn(made.table)];
          arrangement = (holds ? withTableHoldingPlace : rearrange)(arrangement, table);
          if (!holds) nodesAsPlaced = nodes;
          else {
            const at = new Map(before.map((each, position) => [each.rowKey, position]));
            const held = nodesAsPlaced;
            nodesAsPlaced = nodes.map((each) => {
              const positionBefore = at.get(each.rowKey);
              return positionBefore !== undefined && before[positionBefore].kind === each.kind ? held[positionBefore] : each;
            });
          }
        }
        const nodeByKey = new Map(nodes.map((each) => [each.rowKey, each]));
        const expected = arranged(nodesAsPlaced, by).map((each) => nodeByKey.get(each.rowKey)!);
        expect(nodesIn(arrangement).map((each) => each.rowKey)).toEqual(expected.map((each) => each.rowKey));
        expect(nodesIn(arrangement).every((each, position) => each === expected[position])).toBe(true);
      }),
      { numRuns: 150 },
    );
  });

  it("shows each row once even when the rule's comparison is not consistent", () => {
    // As a comparison of numbers as numbers and the rest as text is: 9 < 10 < "1x" < 9.
    const compare = (a: TreeNode, b: TreeNode) => ((valueOf(a) - valueOf(b) + 9) % 3) - 1;
    fc.assert(
      fc.property(nodeList, fc.array(updateOf(key, node), { maxLength: 20 }), (initial, updates) => {
        let table = tableOf(initial);
        let arrangement = arrange(table, { compare });
        for (const update of updates) {
          const made = updateNodes(table, [update]);
          if (made.ok) arrangement = rearrange(arrangement, (table = made.table));
        }
        expect(new Set(nodesIn(arrangement))).toEqual(new Set(nodesIn(table)));
        expect(nodeCount(arrangement)).toBe(nodeCount(table));
      }),
      { numRuns: 1000 },
    );
  });
});
