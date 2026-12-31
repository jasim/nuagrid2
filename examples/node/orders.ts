// Uses the grid runtime from Node, without React. Each step prints a title,
// makes one change, and prints the grid. Run it with `pnpm example:node`.

import { setTimeout as sleep } from "node:timers/promises";
import {
  arrange,
  createChildPath,
  createEntityRowId,
  createGridRuntime,
  createInMemoryDataSource,
  createNodeTable,
  rearrange,
  createRootPath,
  cutPage,
  rowCount,
  rowKeyOf,
  rowsBetween,
  topics,
  updateNodes,
  type DataSource,
  type GridRuntime,
  type NodeTableResult,
  type RowNode,
} from "@nuagrid2/core";

// Two levels: orders, and the lines under each order.
const schema = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }, { id: "total" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "item" }, { id: "qty" }], childLevels: [] },
  },
};

// A level is identified by its path, and a row by its row id.
const ordersPath = createRootPath("orders");
const order1 = createEntityRowId(ordersPath, "1");
const linesOfOrder1 = createChildPath(ordersPath, "1", "lines");

// ---- Part 1: rows in memory ----

title("Create a grid with all rows collapsed");
const lines1 = [line("a", "Coffee", 6), line("b", "Filters", 10)];
const lines2 = [line("a", "Tea", 8)];
const source = createInMemoryDataSource([order("1", "Northwind", 400, lines1), order("2", "Harbor", 150, lines2)]);
const grid = createGridRuntime({ schema, dataSource: source, areDetailsExpandedByDefault: false });
print(grid);

title("Expand order 1");
grid.dispatch({ do: "setDetailsExpanded", rowId: order1, isExpanded: true });
print(grid);

title("Change the quantity of a line");
source.updateRows(linesOfOrder1, [{ kind: "replace", node: line("a", "Coffee", 9) }]);
print(grid);

title("Commit a new total for order 1, as a grid does when it saves one");
const { values: valuesBefore } = order("1", "Northwind", 400);
console.log(" ", source.commit(ordersPath, [{ kind: "set", rowKey: "1", colId: "total", value: 450, valuesBefore }]));
print(grid);

title("Insert order 3");
source.updateRows(ordersPath, [{ kind: "insert", node: order("3", "Fernway", 800, []) }]);
print(grid);

title("Remove order 2");
source.updateRows(ordersPath, [{ kind: "remove", rowKey: "2" }]);
print(grid);

title("Subscribe to the total of order 1, then change it");
const total = topics.cell(order1, "total");
grid.subscribe(total, () => console.log("  listener called, total =", grid.read(total)?.value));
source.updateRows(ordersPath, [{ kind: "replace", node: order("1", "Northwind", 500, lines1) }]);

title("Change it twice in a batch: the listener is called once");
grid.batch(() => {
  source.updateRows(ordersPath, [{ kind: "replace", node: order("1", "Northwind", 600, lines1) }]);
  source.updateRows(ordersPath, [{ kind: "replace", node: order("1", "Northwind", 700, lines1) }]);
});

title("Expand an order that does not exist: the command is refused");
const order99 = createEntityRowId(ordersPath, "99");
console.log(" ", grid.dispatch({ do: "setDetailsExpanded", rowId: order99, isExpanded: true }));

title("Collapse order 1");
grid.dispatch({ do: "setDetailsExpanded", rowId: order1, isExpanded: false });
print(grid);

title("Dispose the grid: every later command is refused");
grid.dispose();
console.log(" ", grid.dispatch({ do: "refetchWhenShown", path: ordersPath }));

// ---- Part 2: a query, and pages ----
// The grid sends the query and the page with every fetch. The in-memory source sorts by the query, with the
// `compare` of the columns it is given, and `cutPage` cuts the page out of the sorted rows.

title("Create a grid that shows two orders on a page");
const fourOrders = createInMemoryDataSource(
  [order("1", "Northwind", 400), order("2", "Harbor", 150), order("3", "Fernway", 800), order("4", "Lumen", 50)],
  { columns: { orders: [{ id: "total", compare: (a, b) => Number(a) - Number(b) }] } },
);
const pagedOrders: DataSource = {
  ...fourOrders,
  // `areDetailsExpandedByDefault` is false and nothing is expanded, so only the orders are fetched.
  fetch: (request) => cutPage(fourOrders.fetch(request).nodes, request.page, 2),
};
const pagedGrid = createGridRuntime({ schema, dataSource: pagedOrders, areDetailsExpandedByDefault: false });
print(pagedGrid);

title("Turn to page 2");
console.log("  ended:", await pagedGrid.setPage(ordersPath, { number: 2 }));
print(pagedGrid);

title("Sort by total, largest first: a new query starts at page 1");
const byTotal = { sort: [{ colId: "total", direction: "descending" }] } as const;
console.log("  ended:", await pagedGrid.setQuery(ordersPath, byTotal));
print(pagedGrid);

title("Set an equal query: nothing is fetched");
console.log("  ended:", await pagedGrid.setQuery(ordersPath, { ...byTotal }));

// ---- Part 3: rows that a data source of your own sorts and filters ----
// The data source keeps its rows in a table, and returns an arrangement of the table.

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
  dataSource: { fetch: () => ({ nodes: arrangement }) },
  areDetailsExpandedByDefault: false,
});
print(sortedGrid);

title("Change the total of order 3 to 200, arrange again and refetch");
table = tableFrom(updateNodes(table, [{ kind: "replace", node: order("3", "Fernway", 200) }]));
arrangement = rearrange(arrangement, table);
sortedGrid.refetchWhenShown(ordersPath);
print(sortedGrid);

// ---- Part 4: rows from a server ----

title("Create a grid whose rows take 50 ms to fetch");
let isServerUp = true;
async function fetchOrders() {
  await sleep(50);
  if (!isServerUp) throw new Error("server is down");
  return { nodes: [order("1", "Northwind", 400), order("2", "Harbor", 150)] };
}
const remoteGrid = createGridRuntime({
  schema,
  dataSource: { fetch: fetchOrders },
  areDetailsExpandedByDefault: false,
});
print(remoteGrid);

remoteGrid.on("error", (error) => console.log("  error listener called:", String(error)));

title("Wait for the rows");
await remoteGrid.whenIdle();
print(remoteGrid);

title("Refetch while the server is down: the previous rows are kept");
isServerUp = false;
console.log("  ended:", await remoteGrid.refetchImmediate(ordersPath));
print(remoteGrid);

title("Refetch after the server is back");
isServerUp = true;
console.log("  ended:", await remoteGrid.refetchImmediate(ordersPath));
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

/** Prints each open level with its status, its page when it has one, and its rows. */
function print(grid: GridRuntime, path = ordersPath, indent = "  "): void {
  const { status, page } = grid.read(topics.level(path))!;
  const rows = grid.read(topics.listedRows(path))!;
  console.log(`${indent}[${status}${page ? `, page ${page.number} of ${page.pageCount}` : ""}]`);
  for (const row of rowsBetween(rows, 0, rowCount(rows))) {
    console.log(`${indent}${rowKeyOf(row.id)}  ${Object.values(row.values).join("  ")}`);
    for (const detailPath of grid.read(topics.row(row.id))!.detailPaths) print(grid, detailPath, `${indent}     `);
  }
}
