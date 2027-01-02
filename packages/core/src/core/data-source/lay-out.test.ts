import { describe, expect, it } from "vitest";
import { NodeArrangement, NodeTable } from "../node-table";
import type { RowNode } from "../shared";
import { appendTotalRow, cutPage, layOutByGroups, layOutByParentKey, type GroupColumn } from "./index";

const account = (rowKey: string, parent_id?: unknown): RowNode => ({
  rowKey,
  levelName: "accounts",
  values: { name: rowKey, parent_id },
});
const tableOf = (nodes: readonly RowNode[]): NodeTable => {
  const made = NodeTable.create(nodes);
  if (!made.ok) throw new Error(made.problem);
  return made.table;
};
/** Each row by its key, with a dot for each step it stands in. */
const outline = (nodes: readonly RowNode[]) => nodes.map(({ rowKey, depth = 0 }) => "·".repeat(depth) + rowKey);

describe("layOutByParentKey", () => {
  it("puts each row under its parent, one further in, and keeps the order of rows that stand together", () => {
    const flat = [
      account("petty cash", "cash"),
      account("income", null),
      account("equipment", "assets"),
      account("assets", ""),
      account("cash", "assets"),
      account("sales", "income"),
    ];
    expect(outline(layOutByParentKey(flat, "parent_id"))).toEqual([
      "income",
      "·sales",
      "assets",
      "·equipment",
      "·cash",
      "··petty cash",
    ]);
  });

  it("finds a parent whose key is given as a number, as a database has it", () => {
    expect(outline(layOutByParentKey([account("12", 7), account("7")], "parent_id"))).toEqual(["7", "·12"]);
  });

  it("puts a row at the top when its parent is not among the rows, with its own rows under it", () => {
    const orphans = [account("assets"), account("sales", "income"), account("online", "sales")];
    expect(outline(layOutByParentKey(orphans, "parent_id"))).toEqual(["assets", "sales", "·online"]);
  });

  it("takes a node table and an arrangement of one, and puts a row whose parent a filter left out at the top", () => {
    const table = tableOf([
      account("assets"),
      account("income"),
      account("cash", "assets"),
      account("sales", "income"),
    ]);
    expect(outline(layOutByParentKey(table, "parent_id"))).toEqual(["assets", "·cash", "income", "·sales"]);
    const withoutIncome = NodeArrangement.arrange(table, { isIncluded: ({ rowKey }) => rowKey !== "income" });
    expect(outline(layOutByParentKey(withoutIncome, "parent_id"))).toEqual(["assets", "·cash", "sales"]);
  });

  it("throws and names a row when rows are under one another, and when one is under itself", () => {
    const loop = [account("assets"), account("a", "b"), account("b", "a")];
    expect(() => layOutByParentKey(loop, "parent_id")).toThrow(/loop, by "parent_id" \(rowKey "[ab]"\)/);
    expect(() => layOutByParentKey([account("a", "a")], "parent_id")).toThrow(/loop.*\(rowKey "a"\)/);
  });

  it("gives the same object for a node that stands as far in as before, and one with only its depth changed when not", () => {
    const [assets, cash, petty] = [account("assets"), account("cash", "assets"), account("petty", "cash")];
    const before = layOutByParentKey([assets, cash, petty], "parent_id");
    expect(before[0]).toBe(assets);
    const cashAtTop = account("cash");
    const after = layOutByParentKey([assets, cashAtTop, petty, account("bank", "assets")], "parent_id");
    expect(outline(after)).toEqual(["assets", "·bank", "cash", "·petty"]);
    expect(after[3]).toEqual({ ...petty, depth: 1 });
    expect(layOutByParentKey([assets, cash, petty], "parent_id")[1]).toBe(before[1]);
  });
});

describe("layOutByGroups", () => {
  const order = (rowKey: string, values: RowNode["values"]): RowNode => ({ rowKey, levelName: "orders", values });
  const status = { id: "status" };
  const customer = { id: "customer" };
  const orders = [
    order("1", { status: "Pending", customer: "Nor", total: 10 }),
    order("2", { status: "Shipped", customer: "Nor", total: 5.5 }),
    order("3", { status: "Pending", customer: "Contoso", total: null }),
    order("4", { status: "Shipped", customer: "Nor", total: 2 }),
  ];
  /** Each heading by its label and count, and each row by its key, with a dot for each step it stands in. */
  const groupedOutline = (nodes: readonly RowNode[]) =>
    nodes.map(
      ({ rowKey, group, depth = 0 }) => "·".repeat(depth) + (group ? `${group.label} (${group.count})` : rowKey),
    );
  const labels = (nodes: readonly RowNode[]) => nodes.flatMap(({ group }) => (group ? [group.label] : []));

  it("puts a heading over the rows of each group, which keep the order they came in", () => {
    const laidOut = layOutByGroups(orders, [status]);
    expect(groupedOutline(laidOut)).toEqual(["Pending (2)", "·1", "·3", "Shipped (2)", "·2", "·4"]);
    expect(laidOut[0]).toMatchObject({
      levelName: "orders",
      kind: "group-header",
      group: { colId: "status", key: "Pending" },
    });
  });

  it("puts the groups of the next column in each group, and tells apart those of one name", () => {
    const laidOut = layOutByGroups(orders, [customer, status]);
    expect(groupedOutline(laidOut)).toEqual([
      "Nor (3)",
      "·Pending (1)",
      "··1",
      "·Shipped (2)",
      "··2",
      "··4",
      "Contoso (1)",
      "·Pending (1)",
      "··3",
    ]);
    expect(new Set(laidOut.map(({ rowKey }) => rowKey)).size).toBe(laidOut.length);
  });

  it("gives a flat list for no column, also of rows that were laid out, and takes an arrangement", () => {
    const inGroups = layOutByGroups(orders, [status]).filter(({ kind }) => kind !== "group-header");
    expect(groupedOutline(layOutByGroups(inGroups, []))).toEqual(["1", "3", "2", "4"]);
    const shipped = NodeArrangement.arrange(tableOf(orders), {
      isIncluded: ({ values }) => values.status !== "Pending",
    });
    expect(groupedOutline(layOutByGroups(shipped, [status]))).toEqual(["Shipped (2)", "·2", "·4"]);
  });

  it("keeps the object of a row that stands as far in as before", () => {
    const before = layOutByGroups(orders, [status]);
    const after = layOutByGroups(orders, [customer]);
    expect(after.find(({ rowKey }) => rowKey === "1")).toBe(before.find(({ rowKey }) => rowKey === "1"));
  });

  it("names a group the same in each answer, and a number other than the text that reads the same", () => {
    const keyOf = (value: unknown) => layOutByGroups([order("1", { status: value })], [status])[0].rowKey;
    expect(keyOf("1")).toBe(keyOf("1"));
    expect(new Set([keyOf("1"), keyOf(1), keyOf(1n), keyOf(true), keyOf("true"), keyOf(null)]).size).toBe(6);
  });

  it("orders groups by the column, by its own order for groups, or as their first rows came, with the blank one last", () => {
    const sizes = ["M", "", "S", undefined, "L", null].map((size, index) => order(`${index}`, { size }));
    const byText = (a: unknown, b: unknown) => String(a).localeCompare(String(b));
    const bySize = (a: unknown, b: unknown) => "SML".indexOf(String(a)) - "SML".indexOf(String(b));
    const labelsBy = (column: Partial<GroupColumn>) => labels(layOutByGroups(sizes, [{ id: "size", ...column }]));
    expect(labelsBy({})).toEqual(["M", "S", "L", "(Blank)"]);
    expect(labelsBy({ compare: byText })).toEqual(["L", "M", "S", "(Blank)"]);
    expect(labelsBy({ compare: byText, group: { compare: bySize } })).toEqual(["S", "M", "L", "(Blank)"]);
    // `compare` orders the values of the column, which these keys are not.
    expect(labelsBy({ compare: byText, group: { getKey: (value) => value && `size ${String(value)}` } })).toEqual([
      "size M",
      "size S",
      "size L",
      "(Blank)",
    ]);
    expect(layOutByGroups(sizes, [{ id: "size" }]).at(-4)!.group).toMatchObject({ key: null, count: 3 });
  });

  it("groups by a part of the value, under the label the column gives it", () => {
    const byMonth = {
      id: "placed",
      group: { getKey: (value: unknown) => String(value).slice(0, 7), formatLabel: (key: unknown) => `Month ${key}` },
    };
    const placed = ["2026-12-01", "2026-11-30", "2026-12-24"].map((day) => order(day, { placed: day }));
    expect(labels(layOutByGroups(placed, [byMonth]))).toEqual(["Month 2026-12", "Month 2026-11"]);
    const byDate = { id: "placed", group: { getKey: () => new Date(0) } };
    expect(() => layOutByGroups(placed, [byDate])).toThrow(/Column "placed": a group key must be .* not a Date/);
  });

  it("totals the columns that say how, in each heading, and leaves out the others", () => {
    const totalsBy = (aggregate: GroupColumn["aggregate"]) =>
      layOutByGroups(
        orders,
        [customer],
        [customer, { id: "total", compare: (a, b) => Number(a) - Number(b), aggregate }],
      ).flatMap(({ kind, values }) => (kind === "group-header" ? [values] : []));
    expect(totalsBy("sum")).toEqual([{ total: 17.5 }, { total: null }]);
    expect(totalsBy("average")).toEqual([{ total: 17.5 / 3 }, { total: null }]);
    expect(totalsBy("min")).toEqual([{ total: 2 }, { total: null }]);
    expect(totalsBy("max")).toEqual([{ total: 10 }, { total: null }]);
    expect(totalsBy("count")).toEqual([{ total: 3 }, { total: 0 }]);
    expect(totalsBy((values) => values.length)).toEqual([{ total: 3 }, { total: 1 }]);
    expect(totalsBy(undefined)).toEqual([{}, {}]);
    expect(() => layOutByGroups(orders, [customer], [{ id: "total", aggregate: "max" }])).toThrow(/"total": "max"/);
  });
});

describe("appendTotalRow", () => {
  const line = (rowKey: string, amount: number, kind?: RowNode["kind"]): RowNode => ({
    rowKey,
    levelName: "lines",
    kind,
    values: { item: rowKey, amount },
  });
  const columns: readonly GroupColumn[] = [
    { id: "item", aggregate: "count" },
    { id: "amount", aggregate: "sum" },
    { id: "note" },
  ];
  const label = { rowKey: "total", levelName: "lines", values: { item: "Total" }, variant: "grand" };
  const total = (amount: number | null) => ({ ...label, kind: "summary", values: { item: "Total", amount } });

  it("adds a summary with the total of each column that has an aggregate, but for the values it is given", () => {
    const lines = [line("kettle", 10), line("grinder", 20)];
    expect(appendTotalRow(lines, columns, label)).toEqual([...lines, total(30)]);
    expect(appendTotalRow(tableOf(lines), columns, label)).toEqual([...lines, total(30)]);
    expect(appendTotalRow([], columns, label)).toEqual([total(null)]);
  });

  it("counts each row once where headings and other summaries hold totals of the rows", () => {
    const lines = [line("kettle", 10), line("grinder", 20)];
    const grouped = layOutByGroups(lines, [{ id: "item" }], columns);
    const nodes = [...grouped, line("subtotal", 30, "summary")];
    expect(appendTotalRow(nodes, columns, label)).toEqual([...nodes, total(30)]);
  });

  it("totals the innermost rows of a tree in a column that is rolled up, and every row in one that is not", () => {
    const under = (parent: string, node: RowNode): RowNode => ({ ...node, values: { ...node.values, parent } });
    const costs = [
      line("costs", 30),
      under("costs", line("travel", 10)),
      under("costs", line("meals", 20)),
      line("rent", 1200),
      line("office", 500),
      under("office", line("paper", 200)),
      under("office", line("ink", 300)),
    ];
    const totalBy = (aggregate: GroupColumn["aggregate"], isRolledUp: boolean) =>
      appendTotalRow(layOutByParentKey(costs, "parent"), [{ id: "amount", aggregate, isRolledUp }], label).at(-1)!
        .values.amount;
    expect(totalBy("sum", true)).toBe(1730);
    expect(totalBy("average", true)).toBe(346);
    expect(totalBy("count", true)).toBe(5);
    expect(totalBy("count", false)).toBe(7);
  });
});

describe("cutPage", () => {
  const orders = ["1", "2", "3", "4", "5"].map((rowKey): RowNode => ({ rowKey, levelName: "orders", values: {} }));

  it("gives the rows of one page, and says whether it is the last", () => {
    const middle = { nodes: [orders[2], orders[3]], page: { number: 2, isLast: false, pageCount: 3 } };
    expect(cutPage(orders, { number: 2 }, 2)).toEqual(middle);
    expect(cutPage(tableOf(orders), { number: 2 }, 2)).toEqual(middle);
    expect(cutPage(orders, { number: 3 }, 2)).toEqual({
      nodes: [orders[4]],
      page: { number: 3, isLast: true, pageCount: 3 },
    });
  });

  it("counts and cuts the rows that an arrangement includes, in its order", () => {
    const reversed = NodeArrangement.arrange(tableOf(orders), {
      isIncluded: ({ rowKey }) => rowKey !== "5",
      compare: (a, b) => Number(b.rowKey) - Number(a.rowKey),
    });
    expect(cutPage(reversed, { number: 2 }, 2)).toEqual({
      nodes: [orders[1], orders[0]],
      page: { number: 2, isLast: true, pageCount: 2 },
    });
  });

  it("gives an empty last page beyond the last one, and one empty page for a list with no rows", () => {
    const beyond = { nodes: [], page: { number: 4, isLast: true, pageCount: 3 } };
    expect(cutPage(orders, { number: 4 }, 2)).toEqual(beyond);
    expect(cutPage(tableOf(orders), { number: 4 }, 2)).toEqual(beyond);
    expect(cutPage([], { number: 1 }, 2)).toEqual({ nodes: [], page: { number: 1, isLast: true, pageCount: 1 } });
  });
});
