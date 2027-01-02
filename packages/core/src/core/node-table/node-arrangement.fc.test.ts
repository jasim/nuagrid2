import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NodeUpdate, RowKey, RowNode } from "../shared";
import { NodeArrangement, NodeTable, type ArrangementRule } from "./index";

// The judge of every answer is a plain array, filtered and sorted from the start each time.

const keys: readonly RowKey[] = [..."abcdefghijkl"];
const key = fc.constantFrom(...keys);
const nodeOf = (rowKey: RowKey, value: number, kind?: RowNode["kind"]): RowNode => ({
  rowKey,
  kind,
  levelName: "orders",
  values: { value },
});
const kinds = [undefined, undefined, undefined, undefined, "summary", "static"] as const;
// The same few objects come up again and again, as a host's do when it moves a row or puts one back.
const node = fc.constantFrom(
  ...keys.flatMap((rowKey) =>
    [0, 1, 2, 3, 4, 5].map((value, i) => nodeOf(rowKey, value, kinds[(i + rowKey.charCodeAt(0)) % kinds.length])),
  ),
);
const nodeList = fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey });

const valueOf = (each: RowNode) => each.values.value as number;
const rule: fc.Arbitrary<ArrangementRule> = fc
  .record({ atLeast: fc.option(fc.nat(4)), direction: fc.constantFrom(0, 1, -1) })
  .map(({ atLeast, direction }) => ({
    ...(atLeast === null ? {} : { isIncluded: (each: RowNode) => valueOf(each) >= atLeast }),
    ...(direction === 0 ? {} : { compare: (a: RowNode, b: RowNode) => direction * (valueOf(a) - valueOf(b)) }),
  }));

function arranged(
  nodes: readonly RowNode[],
  { isIncluded = () => true, compare }: ArrangementRule,
): readonly RowNode[] {
  const isBesideTheData = (each: RowNode) => each.kind === "summary" || each.kind === "static";
  const included = nodes.filter((each) => isBesideTheData(each) || isIncluded(each));
  if (!compare) return included;
  const firstOther = nodes.findIndex((each) => !isBesideTheData(each));
  const top = nodes.slice(0, firstOther === -1 ? nodes.length : firstOther);
  return [
    ...top,
    ...included.filter((each) => !isBesideTheData(each)).sort(compare),
    ...included.filter((each) => isBesideTheData(each) && !top.includes(each)),
  ];
}

const updateOf = (rowKey: fc.Arbitrary<RowKey>, node: fc.Arbitrary<RowNode>): fc.Arbitrary<NodeUpdate> =>
  fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant("replace" as const), node }) },
    {
      weight: 2,
      arbitrary: fc.record(
        { kind: fc.constant("insert" as const), node, beforeRowKey: rowKey },
        { requiredKeys: ["kind", "node"] },
      ),
    },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant("remove" as const), rowKey }) },
  );

const tableOf = (nodes: readonly RowNode[], previous?: NodeTable): NodeTable => {
  const made = NodeTable.create(nodes, { previous });
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const nodesIn = (from: NodeTable | NodeArrangement) =>
  Array.from({ length: NodeTable.count(from) }, (_, position) => NodeTable.at(from, position)!);

function expectIncludes(arrangement: NodeArrangement, expected: readonly RowNode[]): void {
  const included = nodesIn(arrangement);
  expect(included.map((each) => each.rowKey)).toEqual(expected.map((each) => each.rowKey));
  expect(included.every((each, position) => each === expected[position])).toBe(true);
  for (const rowKey of keys)
    expect(NodeTable.positionOf(arrangement, rowKey)).toBe(expected.findIndex((each) => each.rowKey === rowKey));
  const scanned: RowNode[] = [];
  NodeTable.scan(arrangement, (batch) => void scanned.push(...batch));
  expect(scanned).toEqual(expected);
}

/** `nodes`, with each row as it was last placed if only its values changed since. */
function heldIn(
  nodes: readonly RowNode[],
  nodesBefore: readonly RowNode[],
  nodesAsPlacedBefore: readonly RowNode[],
): readonly RowNode[] {
  return nodes.map((each) => {
    const at = nodesBefore.findIndex(({ rowKey }) => rowKey === each.rowKey);
    return at !== -1 && nodesBefore[at].kind === each.kind ? nodesAsPlacedBefore[at] : each;
  });
}
const inOrderOf = (nodes: readonly RowNode[], placed: readonly RowNode[]) =>
  placed.map(({ rowKey }) => nodes.find((each) => each.rowKey === rowKey)!);

const placeOf = ({ rowKey, kind = "record" }: RowNode) => `${rowKey} ${kind}`;

type Version = { table: NodeTable; nodes: readonly RowNode[] };
type Sample = Version & { arrangement: NodeArrangement; rule: ArrangementRule; nodesAsPlaced: readonly RowNode[] };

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
      isHoldingPlace: fc.boolean(),
    });
    fc.assert(
      fc.property(
        nodeList,
        fc.array(rule, { minLength: 1, maxLength: 3 }),
        fc.array(step, { maxLength: 14 }),
        (initial, rules, steps) => {
          const versions: Version[] = [{ table: tableOf(initial), nodes: initial }];
          const samples: Sample[] = rules.map((each) => ({
            ...versions[0],
            rule: each,
            nodesAsPlaced: initial,
            arrangement: NodeArrangement.arrange(versions[0].table, each),
          }));

          for (const { anyVersion, anySample, change, isHoldingPlace } of steps) {
            const from = versions[anyVersion % versions.length];
            let next = from;
            if (change === "sent again") {
              const nodes = from.nodes.map((each) => ({ ...each }));
              next = { table: tableOf(nodes), nodes };
            } else if (change !== "none") {
              const made = NodeTable.update(from.table, change);
              if (!made.ok) continue;
              next = { table: made.table, nodes: nodesIn(made.table) };
            }
            versions.push(next);

            const before = samples[anySample % samples.length];
            const nodesAsPlaced = isHoldingPlace ? heldIn(next.nodes, before.nodes, before.nodesAsPlaced) : next.nodes;
            const arrangement = (
              isHoldingPlace ? NodeArrangement.replaceTableHoldingRowsInPlace : NodeArrangement.rearrange
            )(before.arrangement, next.table);
            samples.push({ ...next, rule: before.rule, nodesAsPlaced, arrangement });
          }

          const expected = samples.map(({ nodes, nodesAsPlaced, rule: by }) =>
            inOrderOf(nodes, arranged(nodesAsPlaced, by)),
          );
          samples.forEach(({ arrangement }, index) => expectIncludes(arrangement, expected[index]));
          samples.forEach((before, i) =>
            samples.forEach((after, j) => {
              const isInPlace = expected[i].map(placeOf).join() === expected[j].map(placeOf).join();
              const positions = expected[j].flatMap((each, position) =>
                each === expected[i][position] ? [] : [position],
              );
              expect(NodeTable.change(before.arrangement, after.arrangement)).toEqual(
                !isInPlace ? { kind: "sequence" } : positions.length === 0 ? null : { kind: "values", positions },
              );
            }),
          );
        },
      ),
      { numRuns: 3000 },
    );
  });

  it("places the rows that changed among thousands as sorting them all would", () => {
    const rowKey = fc.nat(3000).map((i) => `${i}`);
    const manyNode = fc
      .record({ rowKey, value: fc.nat(100), kind: fc.constantFrom(...kinds) })
      .map((each) => nodeOf(each.rowKey, each.value, each.kind));
    const many = Array.from({ length: 3000 }, (_, i) => nodeOf(`${i}`, (i * 7919) % 101));
    const base = tableOf(many);
    fc.assert(
      fc.property(
        rule,
        fc.array(fc.tuple(updateOf(rowKey, manyNode), fc.boolean()), { maxLength: 30 }),
        (by, updates) => {
          let table = base;
          let nodes: readonly RowNode[] = many;
          let nodesAsPlaced: readonly RowNode[] = many;
          let arrangement = NodeArrangement.arrange(base, by);
          for (const [update, isHoldingPlace] of updates) {
            const made = NodeTable.update(table, [update]);
            if (!made.ok) continue;
            const before = nodes;
            [table, nodes] = [made.table, nodesIn(made.table)];
            arrangement = (isHoldingPlace ? NodeArrangement.replaceTableHoldingRowsInPlace : NodeArrangement.rearrange)(
              arrangement,
              table,
            );
            if (!isHoldingPlace) nodesAsPlaced = nodes;
            else {
              const at = new Map(before.map((each, position) => [each.rowKey, position]));
              const held = nodesAsPlaced;
              nodesAsPlaced = nodes.map((each) => {
                const positionBefore = at.get(each.rowKey);
                return positionBefore !== undefined && before[positionBefore].kind === each.kind
                  ? held[positionBefore]
                  : each;
              });
            }
          }
          const nodeByKey = new Map(nodes.map((each) => [each.rowKey, each]));
          const expected = arranged(nodesAsPlaced, by).map((each) => nodeByKey.get(each.rowKey)!);
          expect(nodesIn(arrangement).map((each) => each.rowKey)).toEqual(expected.map((each) => each.rowKey));
          expect(nodesIn(arrangement).every((each, position) => each === expected[position])).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("shows each row once even when the rule's comparison is not consistent", () => {
    // As a comparison of numbers as numbers and the rest as text is: 9 < 10 < "1x" < 9.
    const compare = (a: RowNode, b: RowNode) => ((valueOf(a) - valueOf(b) + 9) % 3) - 1;
    fc.assert(
      fc.property(nodeList, fc.array(updateOf(key, node), { maxLength: 20 }), (initial, updates) => {
        let table = tableOf(initial);
        let arrangement = NodeArrangement.arrange(table, { compare });
        for (const update of updates) {
          const made = NodeTable.update(table, [update]);
          if (made.ok) arrangement = NodeArrangement.rearrange(arrangement, (table = made.table));
        }
        expect(new Set(nodesIn(arrangement))).toEqual(new Set(nodesIn(table)));
        expect(NodeTable.count(arrangement)).toBe(NodeTable.count(table));
      }),
      { numRuns: 1000 },
    );
  });
});
