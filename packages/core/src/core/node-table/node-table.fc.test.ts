import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NodeUpdate, RowKey, RowNode } from "../shared";
import { NodeTable, type NodeTableResult } from "./index";

// The judge of every answer is a plain array, changed the simplest way.

const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};

const keys: readonly RowKey[] = ["a", "b", "c", "d", "e", "f", "g", "h"];
const key = fc.constantFrom(...keys);
const node: fc.Arbitrary<RowNode> = fc
  .record({
    rowKey: key,
    kind: fc.constantFrom<RowNode["kind"]>(undefined, "record", "summary", "static"),
    value: fc.nat(5),
  })
  .map(({ value, ...rest }) => ({ ...rest, levelName: "orders", values: { value } }));
const nodeList = fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey });
const nodeUpdate: fc.Arbitrary<NodeUpdate> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("replace" as const), node }) },
  {
    weight: 2,
    arbitrary: fc.record(
      { kind: fc.constant("insert" as const), node, beforeRowKey: key },
      { requiredKeys: ["kind", "node"] },
    ),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("remove" as const), rowKey: key }) },
);

// As many as a table of `count` rows can add and still share what it knows of its keys, so that the next
// insert of it starts over. With one more, this one would, and leave nothing behind.
const passingThrough = (count: number) =>
  Array.from({ length: count + 1024 }, (_, i): RowNode => ({
    rowKey: `passing ${i}`,
    levelName: "orders",
    values: {},
  }));
const insertAll = (nodes: readonly RowNode[]) => nodes.map((node): NodeUpdate => ({ kind: "insert", node }));

type Step =
  /** Updates that name a row that is not there, or a key that is taken, are refused. */
  | { readonly do: "update"; readonly updates: readonly NodeUpdate[] }
  /** The rows come again as from a server, some of them other objects. */
  | { readonly do: "replaceAll"; readonly keptFlags: readonly boolean[] }
  | { readonly do: "startOver"; readonly nodes: readonly RowNode[] };
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({ do: fc.constant("update" as const), updates: fc.array(nodeUpdate, { maxLength: 5 }) }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("replaceAll" as const), keptFlags: fc.array(fc.boolean()) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("startOver" as const), nodes: nodeList }) },
);

/** The array after the updates, or null when one of them cannot be made. */
function updated(nodes: readonly RowNode[], updates: readonly NodeUpdate[]): readonly RowNode[] | null {
  const next = [...nodes];
  const at = (rowKey: RowKey) => next.findIndex((each) => each.rowKey === rowKey);
  for (const update of updates) {
    const position = at(update.kind === "remove" ? update.rowKey : update.node.rowKey);
    if (update.kind === "insert") {
      const beforePosition = update.beforeRowKey === undefined ? next.length : at(update.beforeRowKey);
      if (position !== -1 || beforePosition === -1) return null;
      next.splice(beforePosition, 0, update.node);
    } else {
      if (position === -1) return null;
      if (update.kind === "replace") next[position] = update.node;
      else next.splice(position, 1);
    }
  }
  return next;
}

function expectHolds(table: NodeTable, nodes: readonly RowNode[]): void {
  expect(NodeTable.count(table)).toBe(nodes.length);
  nodes.forEach((each, position) => expect(NodeTable.at(table, position)).toBe(each));
  for (const rowKey of keys) {
    expect(NodeTable.positionOf(table, rowKey)).toBe(nodes.findIndex((each) => each.rowKey === rowKey));
  }
  const from = nodes.length >> 2;
  const scanned: RowNode[] = [];
  NodeTable.scan(
    table,
    (batch, firstPosition) => {
      expect(firstPosition).toBe(from + scanned.length);
      scanned.push(...batch);
    },
    from,
  );
  expect(scanned).toEqual(nodes.slice(from));
}

const placeOf = ({ rowKey, kind = "record", variant }: RowNode) => JSON.stringify([rowKey, kind, variant]);

function expectChange(
  before: NodeTable,
  nodesBefore: readonly RowNode[],
  after: NodeTable,
  nodes: readonly RowNode[],
): void {
  const isInPlace = nodes.map(placeOf).join() === nodesBefore.map(placeOf).join();
  const positions = nodes.flatMap((each, position) => (each === nodesBefore[position] ? [] : [position]));
  expect(NodeTable.change(before, after)).toEqual(
    !isInPlace ? { kind: "sequence" } : positions.length === 0 ? null : { kind: "values", positions },
  );
}

describe("a node table", () => {
  it("holds what an array would after any updates, says what changed, and never changes itself", () => {
    fc.assert(
      fc.property(nodeList, fc.array(step, { maxLength: 12 }), (initial, steps) => {
        let nodes: readonly RowNode[] = initial;
        let table = tableOf(NodeTable.create(initial));
        const past: [NodeTable, readonly RowNode[]][] = [[table, nodes]];

        for (const next of steps) {
          const [before, nodesBefore] = [table, nodes];
          if (next.do === "update") {
            const expected = updated(nodes, next.updates);
            const made = NodeTable.update(table, next.updates);
            expect(made.ok).toBe(expected !== null);
            if (!made.ok || expected === null) continue;
            [table, nodes] = [made.table, expected];
          } else {
            nodes =
              next.do === "startOver" ? next.nodes : nodes.map((each, i) => (next.keptFlags[i] ? each : { ...each }));
            table = tableOf(NodeTable.create(nodes, { previous: table }));
          }
          expectHolds(table, nodes);
          expectChange(before, nodesBefore, table, nodes);
          past.push([table, nodes]);
        }
        for (const [each, held] of past) expectHolds(each, held);
      }),
      { numRuns: 2000 },
    );
  });

  it("answers the same whatever is done with the tables it shares rows with", () => {
    // Every step starts from any of the tables there are, so they fork at every depth.
    const anyTable = fc.nat();
    const forkStep = fc.oneof(
      {
        weight: 5,
        arbitrary: fc.record({
          do: fc.constant("update" as const),
          anyTable,
          updates: fc.array(nodeUpdate, { minLength: 1, maxLength: 3 }),
        }),
      },
      { weight: 2, arbitrary: fc.record({ do: fc.constant("passThrough" as const), anyTable }) },
    );
    fc.assert(
      fc.property(
        fc.array(nodeList, { minLength: 1, maxLength: 3 }),
        fc.array(forkStep, { maxLength: 14 }),
        (lists, steps) => {
          const tables = lists.map((nodes): [NodeTable, readonly RowNode[]] => [
            tableOf(NodeTable.create(nodes)),
            nodes,
          ]);

          for (const next of steps) {
            const [table, nodes] = tables[next.anyTable % tables.length];
            if (next.do === "passThrough") {
              NodeTable.update(table, insertAll(passingThrough(nodes.length)));
            } else {
              const expected = updated(nodes, next.updates);
              const made = NodeTable.update(table, next.updates);
              expect(made.ok).toBe(expected !== null);
              if (made.ok && expected !== null) tables.push([made.table, expected]);
            }
          }
          for (const [table, nodes] of tables) expectHolds(table, nodes);
          for (const [before, nodesBefore] of tables) {
            for (const [after, nodes] of tables) expectChange(before, nodesBefore, after, nodes);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("answers the same after many rows came and went, whether in its own past or in a table thrown away", () => {
    fc.assert(
      fc.property(
        nodeList,
        fc.boolean(),
        fc.array(fc.array(nodeUpdate, { maxLength: 3 }), { maxLength: 6 }),
        (initial, isThrownAway, batches) => {
          const passing = passingThrough(initial.length);
          const removeAll = passing.map(({ rowKey }): NodeUpdate => ({ kind: "remove", rowKey }));
          const first = tableOf(NodeTable.create(initial));
          const crowded = tableOf(NodeTable.update(first, insertAll(passing)));
          let nodes: readonly RowNode[] = initial;
          let table = isThrownAway ? first : tableOf(NodeTable.update(crowded, removeAll));
          const past: [NodeTable, readonly RowNode[]][] = [
            [first, nodes],
            [crowded, [...nodes, ...passing]],
            [table, nodes],
          ];

          for (const updates of batches) {
            const expected = updated(nodes, updates);
            const made = NodeTable.update(table, updates);
            expect(made.ok).toBe(expected !== null);
            if (!made.ok || expected === null) continue;
            expectChange(table, nodes, made.table, expected);
            [table, nodes] = [made.table, expected];
            expect(NodeTable.positionOf(table, passing[0].rowKey)).toBe(-1);
            past.push([table, nodes]);
          }
          for (const [each, held] of past) expectHolds(each, held);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("says that many rows changed, rather than name them all", () => {
    const rows = Array.from({ length: 5000 }, (_, i): RowNode => ({
      rowKey: `${i}`,
      levelName: "orders",
      values: { i },
    }));
    const table = tableOf(NodeTable.create(rows));
    const copied = (from: number, to: number) => rows.map((row, i) => (i >= from && i < to ? { ...row } : row));
    const changeTo = (nodes: readonly RowNode[]) =>
      NodeTable.change(table, tableOf(NodeTable.create(nodes, { previous: table })));
    expect(changeTo(copied(2000, 2003))).toEqual({ kind: "values", positions: [2000, 2001, 2002] });
    expect(changeTo(copied(1000, 4000))).toEqual({ kind: "values", positions: "all" });
  });
});
