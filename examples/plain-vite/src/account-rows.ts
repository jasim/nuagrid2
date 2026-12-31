// The chart of accounts as a data source holds it: flat rows, each with the key of its parent in
// `parent_id`. The rows in memory keep them so, and the `fetch` around them lays them out as a tree.

import {
  createInMemoryDataSource,
  createRootPath,
  layOutByParentKey,
  type DataSource,
  type RowNode,
} from "@nuagrid2/core/react";

export const accountsPath = createRootPath("accounts");

type RawAccount = readonly [key: string, name: string, parentKey: string | null, balance: number];

const rawAccounts: readonly RawAccount[] = [
  ["1000", "Assets", null, 0],
  ["1100", "Cash and bank", "1000", 0],
  ["1110", "Petty cash", "1100", 420],
  ["1120", "Checking account", "1100", 18_250],
  ["1130", "Savings account", "1100", 40_000],
  ["1200", "Receivables", "1000", 0],
  ["1210", "Trade debtors", "1200", 12_840],
  ["1500", "Equipment", "1000", 0],
  ["1510", "Roasting machines", "1500", 32_000],
  ["1520", "Delivery van", "1500", 14_500],
  ["2000", "Liabilities", null, 0],
  ["2100", "Trade creditors", "2000", -7_310],
  ["2200", "Loans", "2000", -25_000],
  ["3000", "Income", null, 0],
  ["3100", "Sales", "3000", 0],
  ["3110", "Wholesale", "3100", -61_400],
  ["3120", "Online", "3100", -22_950],
  ["4000", "Expenses", null, 0],
  ["4100", "Green coffee", "4000", 38_700],
  ["4200", "Rent", "4000", 12_000],
];

const rows: readonly RowNode[] = rawAccounts.map(([rowKey, name, parent_id, balance]) => ({
  rowKey,
  levelName: "accounts",
  values: { name, parent_id, balance },
}));

/** The flat accounts, which every save goes to. It reports each, so the grid fetches the tree again. */
export const flatAccounts = createInMemoryDataSource(rows);

export const accountsSource: DataSource = {
  ...flatAccounts,
  fetch: (request) => ({ nodes: layOutByParentKey(flatAccounts.fetch(request).nodes, "parent_id") }),
};
