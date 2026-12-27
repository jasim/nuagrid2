import { describe, expect, it } from "vitest";
import type { RowNode } from "../shared";
import { NodeArrangement, NodeTable, type NodeTableResult } from "./index";

// A table keeps its rows in chunks of 1,024. The plain array of the same rows is the judge.

const order = (rowKey: string, number: number): RowNode => ({ rowKey, levelName: "orders", values: { number } });
const numberOf = (node: RowNode) => node.values.number as number;
const tableOf = (made: NodeTableResult): NodeTable => {
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};

/** The keys of the rows that a scan from `from` up to `to` gives, each batch starting where the one before ended. */
function scannedKeys(nodes: NodeTable | NodeArrangement, from: number, to: number) {
  const keys: RowNode["rowKey"][] = [];
  NodeTable.scan(
    nodes,
    (batch, firstPosition) => {
      expect(firstPosition).toBe(from + keys.length);
      keys.push(...batch.map((node) => node.rowKey));
    },
    from,
    to,
  );
  return keys;
}
const keysOf = (rows: readonly RowNode[]) => rows.map((node) => node.rowKey);

const rows = Array.from({ length: 3000 }, (_, i) => order(`${i}`, i));
const table = tableOf(NodeTable.create(rows));

describe("reading a table of more than 1,024 rows", () => {
  it("gives part of it that crosses from one chunk into the next", () => {
    expect(scannedKeys(table, 1000, 1050)).toEqual(keysOf(rows.slice(1000, 1050)));
    expect(scannedKeys(table, 1000, 2500)).toEqual(keysOf(rows.slice(1000, 2500)));
  });

  it("gives its rows in the order they were sorted into", () => {
    const largestFirst = NodeArrangement.arrange(table, { compare: (a, b) => numberOf(b) - numberOf(a) });
    const sorted = [...rows].reverse();
    expect(scannedKeys(largestFirst, 500, 2000)).toEqual(keysOf(sorted.slice(500, 2000)));
    expect(scannedKeys(largestFirst, 0, 3000)).toEqual(keysOf(sorted));
  });

  it("gives its rows where an insert and a remove left them", () => {
    const added = order("added", -1);
    const edited = tableOf(
      NodeTable.update(table, [
        { kind: "insert", node: added, beforeRowKey: "1500" },
        { kind: "remove", rowKey: "10" },
      ]),
    );
    const expected = [...rows.slice(0, 10), ...rows.slice(11, 1500), added, ...rows.slice(1500)];
    expect(scannedKeys(edited, 500, 2000)).toEqual(keysOf(expected.slice(500, 2000)));
    expect(scannedKeys(edited, 0, 3000)).toEqual(keysOf(expected));
  });
});

describe("the row with a key", () => {
  it("is the row given, and there is none for a key that no row has or whose row an arrangement leaves out", () => {
    const large = NodeArrangement.arrange(table, { isIncluded: (node) => numberOf(node) >= 2000 });
    expect(NodeTable.byKey(table, "1999")).toBe(rows[1999]);
    expect(NodeTable.byKey(table, "3000")).toBeUndefined();
    expect(NodeTable.byKey(large, "2000")).toBe(rows[2000]);
    expect(NodeTable.byKey(large, "1999")).toBeUndefined();
  });
});

describe("the change between two tables that had the same insert and remove, each on its own", () => {
  // As the grid's table and the data source's are after a save.
  const added = order("added", -1);
  const saved = () =>
    tableOf(
      NodeTable.update(table, [
        { kind: "insert", node: added },
        { kind: "remove", rowKey: "10" },
      ]),
    );

  it("is none", () => {
    expect(NodeTable.change(saved(), saved())).toBeNull();
  });

  it("names where a row with other values stands now", () => {
    const written = tableOf(NodeTable.update(saved(), [{ kind: "replace", node: order("2000", -2) }]));
    expect(NodeTable.change(saved(), written)).toEqual({ kind: "values", positions: [1999] });
  });
});
