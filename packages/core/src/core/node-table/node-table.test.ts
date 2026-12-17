import { describe, expect, it } from "vitest";
import type { NodeUpdate, TreeNode } from "../shared";
import { arrangeNodes, createNodeTable, nodeAt, nodeCount, updateNodes, type NodeTable, type NodeTableResult } from "./index";

const node = (rowKey: string): TreeNode => ({ rowKey, levelName: "orders", values: {} });
const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
const tableWith = (...rowKeys: string[]) => tableOf(createNodeTable(rowKeys.map(node)));
const keysOf = (table: NodeTable) => Array.from({ length: nodeCount(table) }, (_, position) => nodeAt(table, position)?.rowKey);

describe("arranging a table", () => {
  it("refuses an order that lists a row that is not there, though a longer table has taken the same order", () => {
    const order = Uint32Array.from([0, 4]);
    expect(keysOf(arrangeNodes(tableWith("a", "b", "c", "d", "e"), order))).toEqual(["a", "e"]);
    expect(() => arrangeNodes(tableWith("a", "b", "c"), order)).toThrow(/not there/);
  });

  it("refuses a position past the end of a table that was updated or filtered, rather than give another row", () => {
    const insert: NodeUpdate = { do: "insert", node: node("d") };
    const updated = tableOf(updateNodes(tableWith("a", "b", "c"), [insert]));
    expect(keysOf(arrangeNodes(updated, Uint32Array.from([3, 1])))).toEqual(["d", "b"]);
    expect(() => arrangeNodes(updated, Uint32Array.from([1, 9]))).toThrow(/not there/);

    const filtered = arrangeNodes(updated, Uint32Array.from([2, 3]));
    expect(() => arrangeNodes(filtered, Uint32Array.from([0, 2]))).toThrow(/not there/);
  });
});
