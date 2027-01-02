import { describe, expect, it } from "vitest";
import type { NodeUpdate, RowNode } from "../shared";
import { NodeArrangement, NodeTable, type ArrangementRule, type NodeTableResult } from "./index";

const order = (rowKey: string, total: number, kind?: RowNode["kind"]): RowNode => ({
  rowKey,
  kind,
  levelName: "orders",
  values: { total },
});
const totalOf = (node: RowNode) => node.values.total as number;
const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const updated = (table: NodeTable, ...updates: NodeUpdate[]) => tableOf(NodeTable.update(table, updates));
const included = (arrangement: NodeArrangement) =>
  Array.from({ length: NodeTable.count(arrangement) }, (_, position) => NodeTable.at(arrangement, position)!).map(
    (node) => `${node.rowKey} ${totalOf(node)}`,
  );

const orders = tableOf(NodeTable.create([order("a", 30), order("b", 10), order("c", 20), order("d", 5)]));
const atLeastTenByTotal: ArrangementRule = {
  isIncluded: (node) => totalOf(node) >= 10,
  compare: (a, b) => totalOf(a) - totalOf(b),
};

describe("sorting and filtering a table", () => {
  it("lets an edited row hold its place until the rows are arranged again", () => {
    const before = NodeArrangement.arrange(orders, atLeastTenByTotal);
    expect(included(before)).toEqual(["b 10", "c 20", "a 30"]);

    const edited = updated(orders, { kind: "replace", node: order("b", 40) }, { kind: "replace", node: order("c", 1) });
    const held = NodeArrangement.replaceTableHoldingRowsInPlace(before, edited);
    expect(included(held)).toEqual(["b 40", "c 1", "a 30"]);
    expect(included(NodeArrangement.rearrange(held, edited))).toEqual(["a 30", "b 40"]);
  });

  it("puts a new row in its place among rows that hold theirs", () => {
    const edited = updated(orders, { kind: "replace", node: order("b", 40) });
    const inserted = updated(edited, { kind: "insert", node: order("e", 15) });
    expect(
      included(
        NodeArrangement.replaceTableHoldingRowsInPlace(
          NodeArrangement.replaceTableHoldingRowsInPlace(NodeArrangement.arrange(orders, atLeastTenByTotal), edited),
          inserted,
        ),
      ),
    ).toEqual(["b 40", "e 15", "c 20", "a 30"]);
  });

  it("still has the rows that a filter leaves out", () => {
    const filtered = NodeArrangement.arrange(orders, atLeastTenByTotal);
    const raised = updated(orders, { kind: "replace", node: order("d", 25) });
    expect(included(NodeArrangement.rearrange(filtered, raised))).toEqual(["b 10", "c 20", "d 25", "a 30"]);
  });

  it("leaves an opening balance on top and a closing one below", () => {
    const ledger = tableOf(
      NodeTable.create([
        order("opening", 100, "summary"),
        order("a", 30),
        order("b", 10),
        order("closing", 0, "summary"),
      ]),
    );
    expect(included(NodeArrangement.arrange(ledger, atLeastTenByTotal))).toEqual([
      "opening 100",
      "b 10",
      "a 30",
      "closing 0",
    ]);
  });

  it("leaves a banner on top, and a blank line with the total under it", () => {
    const expenses = tableOf(
      NodeTable.create([
        order("banner", 0, "static"),
        order("a", 30),
        order("b", 10),
        order("c", 5),
        order("blank", 0, "static"),
        order("total", 45, "summary"),
      ]),
    );
    expect(included(NodeArrangement.arrange(expenses, atLeastTenByTotal))).toEqual([
      "banner 0",
      "b 10",
      "a 30",
      "blank 0",
      "total 45",
    ]);
  });

  it("goes from one table to another made from the same one, where the same row stands elsewhere", () => {
    const equal: ArrangementRule = { compare: () => 0 };
    const row = order("e", 0);
    const onTop = updated(orders, { kind: "insert", node: row, beforeRowKey: "a" });
    const below = updated(orders, { kind: "insert", node: row });
    expect(included(NodeArrangement.rearrange(NodeArrangement.arrange(onTop, equal), below))).toEqual([
      "a 30",
      "b 10",
      "c 20",
      "d 5",
      "e 0",
    ]);
  });
});
