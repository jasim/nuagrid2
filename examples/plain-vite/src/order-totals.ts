// The totals of the orders, kept as a server keeps them: a save of a line also saves the line's own total, and the
// units and the total of its order.

import {
  appendTotalRow,
  createRootPath,
  levelNameOf,
  nodeAt,
  nodePositionOf,
  pathEdgesOf,
  type CommitOperation,
  type CommitResult,
  type FetchAnswer,
  type InMemoryDataSource,
  type LevelPath,
  type NodeTable,
  type RowNode,
} from "@nuagrid2/core/react";
import { ordersSchema } from "./orders";

const ordersPath = createRootPath("orders");
const lineTotalOf = ({ qty, price }: RowNode["values"]) => Number(qty ?? 0) * Number(price ?? 0);

/** `lines` with a total below them. */
function appendLinesTotal(lines: FetchAnswer["nodes"]): readonly RowNode[] {
  const { columns } = ordersSchema.levels.lines;
  return appendTotalRow(lines, columns, { rowKey: "total", levelName: "lines", values: { item: "Total" } });
}

/** `orders`, whose lines end in a total, and where a save of a line also saves the totals that it changes. */
export function keepTotals(orders: InMemoryDataSource): InMemoryDataSource {
  /**
   * Saves a line and its total in one commit, because the grid fetches the lines as soon as a commit is made. The answer
   * has the total too, because the grid shows it before it has the fetched lines.
   */
  function commitLine(path: LevelPath, operation: CommitOperation): CommitResult {
    switch (operation.kind) {
      case "insert": {
        const values = { ...operation.values, lineTotal: lineTotalOf(operation.values) };
        return orders.commit(path, [{ ...operation, values }])[0];
      }
      case "set": {
        // With their total the lines are always a list to search, also when their order is gone.
        const line = appendLinesTotal(orders.fetch({ path }).nodes).find(({ rowKey }) => rowKey === operation.rowKey);
        const lineTotal = lineTotalOf({ ...line?.values, [operation.colId]: operation.value });
        // The answer to the second "set" has every value of the line, and so the edited one too.
        return orders.commit(path, [operation, { ...operation, colId: "lineTotal", value: lineTotal }])[1];
      }
      case "remove":
        return orders.commit(path, [operation])[0];
    }
  }

  function saveOrderTotals(linesPath: LevelPath) {
    // The root level is always a table. The lines are a plain empty list when their order is gone.
    const orderRows = orders.fetch({ path: ordersPath }).nodes as NodeTable;
    const order = nodeAt(orderRows, nodePositionOf(orderRows, pathEdgesOf(linesPath).at(-1)!.rowKey));
    if (order === undefined) return;
    const { qty, lineTotal } = appendLinesTotal(orders.fetch({ path: linesPath }).nodes).at(-1)!.values;
    const values = { ...order.values, units: qty ?? 0, total: lineTotal ?? 0 };
    orders.updateRows(ordersPath, [{ kind: "replace", node: { ...order, values } }]);
  }

  return {
    ...orders,
    fetch(request) {
      const { nodes } = orders.fetch(request);
      return { nodes: levelNameOf(request.path) === "lines" ? appendLinesTotal(nodes) : nodes };
    },
    commit(path, operations) {
      if (levelNameOf(path) !== "lines") return orders.commit(path, operations);
      const results = operations.map((operation) => commitLine(path, operation));
      saveOrderTotals(path);
      return results;
    },
  };
}
