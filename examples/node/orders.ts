// Uses the grid runtime from Node, without React. Each step prints a title,
// makes one change, and prints the grid. Run it with `pnpm example:node`.

import { setTimeout as sleep } from "node:timers/promises";
import {
  arrange,
  childPath,
  createEntityRowId,
  createGridRuntime,
  createInMemoryDataSource,
  createNodeTable,
  rearrange,
  rootPath,
  rowCount,
  rowKey,
  rowsBetween,
  topics,
  updateNodes,
  type GridRuntime,
  type NodeTableResult,
  type RowNode,
} from "@strata/core";

// Two levels: orders, and the lines under each order.
const schema = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }, { id: "total" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "item" }, { id: "qty" }], childLevels: [] },
  },
};

// A level is identified by its path, and a row by its row id.
const orders = rootPath("orders");
const order1 = createEntityRowId(orders, "1");
const linesOfOrder1 = childPath(orders, "1", "lines");

// ---- Part 1: rows in memory ----

title("Create a grid with all rows collapsed");
const lines1 = [line("a", "Coffee", 6), line("b", "Filters", 10)];
const lines2 = [line("a", "Tea", 8)];
const source = createInMemoryDataSource([order("1", "Northwind", 400, lines1), order("2", "Harbor", 150, lines2)]);
const grid = createGridRuntime({ schema, dataSource: source, defaultDetailsExpanded: "none" });
const root = rootLevelIdOf(grid);
print(grid);

title("Expand order 1");
grid.dispatch({ do: "setDetailsExpanded", levelId: root, rowId: order1, expanded: true });
print(grid);

title("Change the quantity of a line");
source.updateRows(linesOfOrder1, [{ do: "replace", node: line("a", "Coffee", 9) }]);
print(grid);

title("Insert order 3");
source.updateRows(orders, [{ do: "insert", node: order("3", "Fernway", 800, []) }]);
print(grid);

title("Remove order 2");
source.updateRows(orders, [{ do: "remove", rowKey: "2" }]);
print(grid);

title("Subscribe to the total of order 1, then change it");
const total = topics.cell(root, order1, "total");
grid.subscribe(total, () => console.log("  listener called, total =", grid.read(total)?.value));
source.updateRows(orders, [{ do: "replace", node: order("1", "Northwind", 500, lines1) }]);

title("Change it twice in a batch: the listener is called once");
grid.batch(() => {
  source.updateRows(orders, [{ do: "replace", node: order("1", "Northwind", 600, lines1) }]);
  source.updateRows(orders, [{ do: "replace", node: order("1", "Northwind", 700, lines1) }]);
});

title("Expand an order that does not exist: the command is refused");
const order99 = createEntityRowId(orders, "99");
console.log(" ", grid.dispatch({ do: "setDetailsExpanded", levelId: root, rowId: order99, expanded: true }));

title("Collapse order 1");
grid.dispatch({ do: "setDetailsExpanded", levelId: root, rowId: order1, expanded: false });
print(grid);

title("Dispose the grid: every later command is refused");
grid.dispose();
console.log(" ", grid.dispatch({ do: "refetch", levelId: root }));

// ---- Part 2: sorted and filtered rows ----
// The data source sorts and filters. It keeps its rows in a table, and returns an arrangement of the table.

title("Show orders over 100, smallest total first");
let table = tableFrom(
  createNodeTable([order("1", "Northwind", 400), order("2", "Harbor", 150), order("3", "Fernway", 50)]),
);
let arrangement = arrange(table, {
  isIncluded: (node) => Number(node.values.total) > 100,
  compare: (a, b) => Number(a.values.total) - Number(b.values.total),
});
const sortedGrid = createGridRuntime({
  schema,
  dataSource: { level: () => ({ fetch: () => ({ nodes: arrangement }) }) },
  defaultDetailsExpanded: "none",
});
print(sortedGrid);

title("Change the total of order 3 to 200, arrange again and refetch");
table = tableFrom(updateNodes(table, [{ do: "replace", node: order("3", "Fernway", 200) }]));
arrangement = rearrange(arrangement, table);
sortedGrid.dispatch({ do: "refetch", levelId: rootLevelIdOf(sortedGrid) });
print(sortedGrid);

// ---- Part 3: rows from a server ----

title("Create a grid whose rows take 50 ms to fetch");
let isServerUp = true;
async function fetchOrders() {
  await sleep(50);
  if (!isServerUp) throw new Error("server is down");
  return { nodes: [order("1", "Northwind", 400), order("2", "Harbor", 150)] };
}
const remoteGrid = createGridRuntime({
  schema,
  dataSource: { level: () => ({ fetch: fetchOrders }) },
  defaultDetailsExpanded: "none",
});
print(remoteGrid);

title("Wait for the rows");
await sleep(100);
print(remoteGrid);

title("Refetch while the server is down: the previous rows are kept");
isServerUp = false; // The runtime also reports the error to the console.
remoteGrid.dispatch({ do: "refetch", levelId: rootLevelIdOf(remoteGrid) });
await sleep(100);
print(remoteGrid);

title("Refetch after the server is back");
isServerUp = true;
remoteGrid.dispatch({ do: "refetch", levelId: rootLevelIdOf(remoteGrid) });
await sleep(100);
print(remoteGrid);

// ---- Helpers ----

function order(key: string, customer: string, total: number, lines: readonly RowNode[] = []): RowNode {
  return { rowKey: key, levelName: "orders", values: { customer, total }, childLevels: { lines } };
}

function line(key: string, item: string, qty: number): RowNode {
  return { rowKey: key, levelName: "lines", values: { item, qty } };
}

function tableFrom(result: NodeTableResult) {
  if (!result.ok) throw new Error(result.problem);
  return result.table;
}

function title(text: string): void {
  console.log(`\n${text}`);
}

function rootLevelIdOf(grid: GridRuntime) {
  return grid.read(topics.grid()).rootLevelId;
}

/** Prints each open level with its status and rows. */
function print(grid: GridRuntime, levelId = rootLevelIdOf(grid), indent = "  "): void {
  const { status } = grid.read(topics.level(levelId))!;
  const rows = grid.read(topics.listedRows(levelId))!;
  console.log(`${indent}[${status}]`);
  for (const row of rowsBetween(rows, 0, rowCount(rows))) {
    console.log(`${indent}${rowKey(row.id)}  ${Object.values(row.values).join("  ")}`);
    for (const detail of grid.read(topics.row(levelId, row.id))!.details) print(grid, detail.id, `${indent}     `);
  }
}
