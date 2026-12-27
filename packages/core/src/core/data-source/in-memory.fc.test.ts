import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { answeredNodes } from "../../../testing/answered-nodes";
import { LevelPath, type NodeUpdate, type RowKey, type RowNode } from "../shared";
import { createInMemoryDataSource, type FetchAnswer } from "./index";

const keys: readonly RowKey[] = ["a", "b", "c", "d", "e", "f", "g", "h"];
const key = fc.constantFrom(...keys);
const node: fc.Arbitrary<RowNode> = fc
  .record({ rowKey: key, value: fc.nat(5) })
  .map(({ rowKey, value }) => ({ rowKey, levelName: "orders", values: { value } }));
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

/** The rows after the updates, made the simplest way, or null when one of them cannot be made. */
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

describe("updating rows in memory", () => {
  it("makes each batch of updates in turn, or none of it, and keeps the objects of the other rows", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(node, { selector: ({ rowKey }) => rowKey }),
        fc.array(fc.array(nodeUpdate, { maxLength: 5 }), { maxLength: 6 }),
        (initial, batches) => {
          const source = createInMemoryDataSource(initial);
          const orders = LevelPath.root("orders");
          const { signal } = new AbortController();
          let nodes: readonly RowNode[] = initial;
          for (const updates of batches) {
            const expected = updated(nodes, updates);
            if (expected === null) expect(() => source.updateRows(orders, updates)).toThrow(/^updates|updateRows/);
            else source.updateRows(orders, updates);
            nodes = expected ?? nodes;
            const held = answeredNodes(source.fetch({ path: orders }, signal) as FetchAnswer);
            expect(held.length).toBe(nodes.length);
            held.forEach((each, position) => expect(each).toBe(nodes[position]));
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
