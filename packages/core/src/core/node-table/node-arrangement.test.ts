import { describe, expect, it } from "vitest";
import type { NodeUpdate, TreeNode } from "../shared";
import { arrange, createNodeTable, nodeAt, nodeCount, rearrange, updateNodes, withTableHoldingPlace, type ArrangementRule, type NodeArrangement, type NodeTable, type NodeTableResult } from "./index";

const order = (rowKey: string, total: number, kind?: "summary"): TreeNode => ({ rowKey, kind, levelName: "orders", values: { total } });
const totalOf = (node: TreeNode) => node.values.total as number;
const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const updated = (table: NodeTable, ...updates: NodeUpdate[]) => tableOf(updateNodes(table, updates));
const included = (arrangement: NodeArrangement) =>
  Array.from({ length: nodeCount(arrangement) }, (_, position) => nodeAt(arrangement, position)!).map((node) => `${node.rowKey} ${totalOf(node)}`);

const orders = tableOf(createNodeTable([order("a", 30), order("b", 10), order("c", 20), order("d", 5)]));
const atLeastTenByTotal: ArrangementRule = { isIncluded: (node) => totalOf(node) >= 10, compare: (a, b) => totalOf(a) - totalOf(b) };

describe("sorting and filtering a table", () => {
  it("lets an edited row hold its place until the rows are arranged again", () => {
    const before = arrange(orders, atLeastTenByTotal);
    expect(included(before)).toEqual(["b 10", "c 20", "a 30"]);

    const edited = updated(orders, { do: "replace", node: order("b", 40) }, { do: "replace", node: order("c", 1) });
    const held = withTableHoldingPlace(before, edited);
    expect(included(held)).toEqual(["b 40", "c 1", "a 30"]);
    expect(included(rearrange(held, edited))).toEqual(["a 30", "b 40"]);
  });

  it("puts a new row in its place among rows that hold theirs", () => {
    const edited = updated(orders, { do: "replace", node: order("b", 40) });
    const inserted = updated(edited, { do: "insert", node: order("e", 15) });
    expect(included(withTableHoldingPlace(withTableHoldingPlace(arrange(orders, atLeastTenByTotal), edited), inserted))).toEqual(["b 40", "e 15", "c 20", "a 30"]);
  });

  it("still has the rows that a filter leaves out", () => {
    const filtered = arrange(orders, atLeastTenByTotal);
    const raised = updated(orders, { do: "replace", node: order("d", 25) });
    expect(included(rearrange(filtered, raised))).toEqual(["b 10", "c 20", "d 25", "a 30"]);
  });

  it("leaves an opening balance on top and a closing one below", () => {
    const ledger = tableOf(createNodeTable([order("opening", 100, "summary"), order("a", 30), order("b", 10), order("closing", 0, "summary")]));
    expect(included(arrange(ledger, atLeastTenByTotal))).toEqual(["opening 100", "b 10", "a 30", "closing 0"]);
  });

  it("goes from one table to another made from the same one, where the same row stands elsewhere", () => {
    const equal: ArrangementRule = { compare: () => 0 };
    const row = order("e", 0);
    const onTop = updated(orders, { do: "insert", node: row, beforeRowKey: "a" });
    const below = updated(orders, { do: "insert", node: row });
    expect(included(rearrange(arrange(onTop, equal), below))).toEqual(["a 30", "b 10", "c 20", "d 5", "e 0"]);
  });
});
