import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NodeUpdate, RowKey, TreeNode } from "../shared";
import {
  arrangeNodes,
  createNodeTable,
  nodeAt,
  nodeCount,
  nodeTableChange,
  positionOf,
  scanNodes,
  updateNodes,
  type NodeTable,
  type NodeTableResult,
} from "./index";

// The judge of every answer is a plain array, changed the simplest way.

const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};

const keys: readonly RowKey[] = ["a", "b", "c", "d", "e", "f", "g", "h"];
const key = fc.constantFrom(...keys);
const node: fc.Arbitrary<TreeNode> = fc
  .record({ rowKey: key, kind: fc.constantFrom<TreeNode["kind"]>(undefined, "record", "summary"), value: fc.nat(5) })
  .map(({ value, ...rest }) => ({ ...rest, levelName: "orders", values: { value } }));
const nodeList = fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey });
const nodeUpdate: fc.Arbitrary<NodeUpdate> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant("replace" as const), node }) },
  {
    weight: 2,
    arbitrary: fc.record(
      { do: fc.constant("insert" as const), node, beforeRowKey: key },
      { requiredKeys: ["do", "node"] },
    ),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("remove" as const), rowKey: key }) },
);

// As many as a table of `count` rows can add and still share what it knows of its keys, so that the next
// insert of it starts over. With one more, this one would, and leave nothing behind.
const passingThrough = (count: number) =>
  Array.from({ length: count + 1024 }, (_, i): TreeNode => ({ rowKey: `passing ${i}`, levelName: "orders", values: {} }));
const insertAll = (nodes: readonly TreeNode[]) => nodes.map((node): NodeUpdate => ({ do: "insert", node }));

type Step =
  /** Updates that name a row that is not there, or a key that is taken, are refused. */
  | { readonly do: "update"; readonly updates: readonly NodeUpdate[] }
  /** Sorts by value, leaving out the smallest. */
  | { readonly do: "arrange"; readonly atLeast: number }
  /** The rows come again as from a server, some of them other objects. */
  | { readonly do: "replaceAll"; readonly isKept: readonly boolean[] }
  | { readonly do: "startOver"; readonly nodes: readonly TreeNode[] };
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ do: fc.constant("update" as const), updates: fc.array(nodeUpdate, { maxLength: 5 }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("arrange" as const), atLeast: fc.nat(2) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("replaceAll" as const), isKept: fc.array(fc.boolean()) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("startOver" as const), nodes: nodeList }) },
);

/** The array after the updates, or null when one of them cannot be made. */
function updated(nodes: readonly TreeNode[], updates: readonly NodeUpdate[]): readonly TreeNode[] | null {
  const next = [...nodes];
  const at = (rowKey: RowKey) => next.findIndex((each) => each.rowKey === rowKey);
  for (const update of updates) {
    const position = at(update.do === "remove" ? update.rowKey : update.node.rowKey);
    if (update.do === "insert") {
      const beforePosition = update.beforeRowKey === undefined ? next.length : at(update.beforeRowKey);
      if (position !== -1 || beforePosition === -1) return null;
      next.splice(beforePosition, 0, update.node);
    } else {
      if (position === -1) return null;
      if (update.do === "replace") next[position] = update.node;
      else next.splice(position, 1);
    }
  }
  return next;
}

function expectHolds(table: NodeTable, nodes: readonly TreeNode[]): void {
  expect(nodeCount(table)).toBe(nodes.length);
  nodes.forEach((each, position) => expect(nodeAt(table, position)).toBe(each));
  for (const rowKey of keys) {
    expect(positionOf(table, rowKey)).toBe(nodes.findIndex((each) => each.rowKey === rowKey));
  }
  const from = nodes.length >> 2;
  const scanned: TreeNode[] = [];
  scanNodes(
    table,
    (some, firstPosition) => {
      expect(firstPosition).toBe(from + scanned.length);
      scanned.push(...some);
    },
    from,
  );
  expect(scanned).toEqual(nodes.slice(from));
}

const placeOf = ({ rowKey, kind = "record", variant }: TreeNode) => JSON.stringify([rowKey, kind, variant]);

function expectChange(before: NodeTable, nodesBefore: readonly TreeNode[], after: NodeTable, nodes: readonly TreeNode[]): void {
  const isInPlace = nodes.map(placeOf).join() === nodesBefore.map(placeOf).join();
  const positions = nodes.flatMap((each, position) => (each === nodesBefore[position] ? [] : [position]));
  expect(nodeTableChange(before, after)).toEqual(
    !isInPlace ? { kind: "order" } : positions.length === 0 ? null : { kind: "values", positions },
  );
}

describe("a node table", () => {
  it("holds what an array would after any updates and orders, says what changed, and never changes itself", () => {
    fc.assert(
      fc.property(nodeList, fc.array(step, { maxLength: 12 }), (initial, steps) => {
        let nodes: readonly TreeNode[] = initial;
        let table = tableOf(createNodeTable(initial));
        const past: [NodeTable, readonly TreeNode[]][] = [[table, nodes]];

        for (const next of steps) {
          const [before, nodesBefore] = [table, nodes];
          if (next.do === "update") {
            const expected = updated(nodes, next.updates);
            const made = updateNodes(table, next.updates);
            expect(made.ok).toBe(expected !== null);
            if (!made.ok || expected === null) continue;
            [table, nodes] = [made.table, expected];
          } else if (next.do === "arrange") {
            const valueAt = (position: number) => nodesBefore[position].values.value as number;
            const order = nodes
              .map((_, position) => position)
              .filter((position) => valueAt(position) >= next.atLeast)
              .sort((a, b) => valueAt(a) - valueAt(b) || a - b);
            table = arrangeNodes(table, Uint32Array.from(order));
            nodes = order.map((position) => nodesBefore[position]);
          } else {
            nodes = next.do === "startOver" ? next.nodes : nodes.map((each, i) => (next.isKept[i] ? each : { ...each }));
            table = tableOf(createNodeTable(nodes, { previous: table }));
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

  it("answers the same whatever is done with the tables it shares rows or orders with", () => {
    // Every step starts from any of the tables there are, so they fork at every depth.
    const anyTable = fc.nat();
    const forkStep = fc.oneof(
      { weight: 5, arbitrary: fc.record({ do: fc.constant("update" as const), anyTable, updates: fc.array(nodeUpdate, { minLength: 1, maxLength: 3 }) }) },
      { weight: 5, arbitrary: fc.record({ do: fc.constant("arrange" as const), anyTable, anyOrder: fc.nat() }) },
      { weight: 2, arbitrary: fc.record({ do: fc.constant("passThrough" as const), anyTable }) },
    );
    // Each is one object, given to tables of other lengths. Some list a row twice, or one that is not there.
    const positions = fc.oneof(
      { weight: 4, arbitrary: fc.uniqueArray(fc.nat(7), { maxLength: 6 }) },
      { weight: 1, arbitrary: fc.array(fc.nat(7), { maxLength: 4 }) },
    );
    fc.assert(
      fc.property(
        fc.array(nodeList, { minLength: 1, maxLength: 3 }),
        fc.array(positions, { minLength: 1, maxLength: 3 }),
        fc.array(forkStep, { maxLength: 14 }),
        (lists, orderLists, steps) => {
          const orders = orderLists.map((each) => Uint32Array.from(each));
          const tables = lists.map((nodes): [NodeTable, readonly TreeNode[]] => [tableOf(createNodeTable(nodes)), nodes]);

          for (const next of steps) {
            const [table, nodes] = tables[next.anyTable % tables.length];
            if (next.do === "passThrough") {
              updateNodes(table, insertAll(passingThrough(nodes.length)));
            } else if (next.do === "update") {
              const expected = updated(nodes, next.updates);
              const made = updateNodes(table, next.updates);
              expect(made.ok).toBe(expected !== null);
              if (made.ok && expected !== null) tables.push([made.table, expected]);
            } else {
              const order = orders[next.anyOrder % orders.length];
              const isPossible = new Set(order).size === order.length && order.every((position) => position < nodes.length);
              if (isPossible) tables.push([arrangeNodes(table, order), Array.from(order, (position) => nodes[position])]);
              else expect(() => arrangeNodes(table, order)).toThrow();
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
          const removeAll = passing.map(({ rowKey }): NodeUpdate => ({ do: "remove", rowKey }));
          const first = tableOf(createNodeTable(initial));
          const crowded = tableOf(updateNodes(first, insertAll(passing)));
          let nodes: readonly TreeNode[] = initial;
          let table = isThrownAway ? first : tableOf(updateNodes(crowded, removeAll));
          const past: [NodeTable, readonly TreeNode[]][] = [[first, nodes], [crowded, [...nodes, ...passing]], [table, nodes]];

          for (const updates of batches) {
            const expected = updated(nodes, updates);
            const made = updateNodes(table, updates);
            expect(made.ok).toBe(expected !== null);
            if (!made.ok || expected === null) continue;
            expectChange(table, nodes, made.table, expected);
            [table, nodes] = [made.table, expected];
            expect(positionOf(table, passing[0].rowKey)).toBe(-1);
            past.push([table, nodes]);
          }
          for (const [each, held] of past) expectHolds(each, held);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("says that many rows changed, rather than name them all", () => {
    const rows = Array.from({ length: 5000 }, (_, i): TreeNode => ({ rowKey: `${i}`, levelName: "orders", values: { i } }));
    const table = tableOf(createNodeTable(rows));
    const copied = (from: number, to: number) => rows.map((row, i) => (i >= from && i < to ? { ...row } : row));
    const changeTo = (nodes: readonly TreeNode[]) =>
      nodeTableChange(table, tableOf(createNodeTable(nodes, { previous: table })));
    expect(changeTo(copied(2000, 2003))).toEqual({ kind: "values", positions: [2000, 2001, 2002] });
    expect(changeTo(copied(1000, 4000))).toEqual({ kind: "values", positions: "all" });
  });
});
