import { describe, expect, it, vi } from "vitest";
import { answeredNodes } from "../../../testing/answered-nodes";
import { createColumnFilter } from "../filter";
import {
  LevelPath,
  type CommitOperation,
  type NodeUpdate,
  type OutsideRowsChange,
  type Query,
  type RowNode,
} from "../shared";
import { createInMemoryDataSource, type InMemoryDataSource, type QueryColumn } from "./index";

const line = (rowKey: string): RowNode => ({ rowKey, levelName: "lines", values: {} });
const order = (rowKey: string, lines?: readonly RowNode[]): RowNode => ({
  rowKey,
  levelName: "orders",
  values: {},
  ...(lines ? { childLevels: { lines } } : {}),
});

const orders = LevelPath.root("orders");
const linesOf = (rowKey: string) => LevelPath.child(orders, rowKey, "lines");

/** Reads a level's rows as a grid does, now and again later. */
function open(source: InMemoryDataSource, path: LevelPath) {
  const read = () => answeredNodes(source.fetch({ path }));
  return { read, first: read() };
}

describe("createInMemoryDataSource", () => {
  it("answers each level with the rows the host put there", () => {
    const rows = [order("1", [line("a"), line("b")]), order("2")];
    const source = createInMemoryDataSource(rows);
    expect(open(source, orders).first).toEqual(rows);
    expect(open(source, linesOf("1")).first).toEqual(rows[0].childLevels!.lines);
    expect(open(source, linesOf("2")).first).toEqual([]);
    expect(open(source, linesOf("9")).first).toEqual([]);
  });

  it("takes one child row given without a list", () => {
    const source = createInMemoryDataSource([{ ...order("1"), childLevels: { lines: line("a") } }]);
    expect(open(source, linesOf("1")).first).toEqual([line("a")]);
  });

  it("says which rows have other child-level lists, after all the rows are replaced", () => {
    const [first, second, third, gone] = ["1", "2", "3", "4"].map((key) => order(key, [line("a")]));
    const source = createInMemoryDataSource([first, second, third, gone]);
    const root = open(source, orders);
    const linesOfFirst = open(source, linesOf("1"));
    const notify = vi.fn<(change: OutsideRowsChange) => void>();
    const stop = source.subscribeRowsChanged!(notify);

    // The second moves and has other values, and keeps its lines.
    const renamed = { ...second, values: { customer: "Contoso" } };
    const next = [renamed, order("1", [line("a"), line("b")]), order("3", []), order("5")];
    source.replaceRows(next);
    expect(notify.mock.calls).toEqual([[{ path: orders, changedUnderRowKeys: ["1", "3", "5"] }]]);
    expect(root.read()).toEqual(next);
    expect(linesOfFirst.read()).toHaveLength(2);

    source.replaceRows(next);
    expect(notify).toHaveBeenCalledTimes(1);

    // The same rows once more, but the updates since have ended.
    source.updateRows(linesOf("1"), [{ kind: "remove", rowKey: "a" }]);
    notify.mockClear();
    source.replaceRows(next);
    expect(notify.mock.calls).toEqual([[{ path: orders, changedUnderRowKeys: ["1"] }]]);
    expect(linesOfFirst.read()).toHaveLength(2);
    stop();
    source.replaceRows([]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("makes the host's updates to one level, at any depth, and says that it alone changed", () => {
    const [first, second] = [order("1", [line("a"), line("b")]), order("2", [line("a")])];
    const source = createInMemoryDataSource([first, second]);
    const root = open(source, orders);
    const lines = open(source, linesOf("1"));
    const notify = vi.fn<(change: OutsideRowsChange) => void>();
    source.subscribeRowsChanged!(notify);

    const sold = { ...line("a"), values: { qty: 2 } };
    source.updateRows(linesOf("1"), [
      { kind: "replace", node: sold },
      { kind: "insert", node: line("c"), beforeRowKey: "b" },
    ]);
    expect(notify.mock.calls).toEqual([[{ path: linesOf("1"), changedUnderRowKeys: ["c"] }]]);
    expect(lines.read()).toEqual([sold, line("c"), line("b")]);
    expect(root.read()).toEqual([first, second]);

    // Other values for a row leave the rows under it as they were updated.
    const renamed = { ...first, values: { customer: "Contoso" } };
    source.updateRows(orders, [{ kind: "replace", node: renamed }]);
    expect(root.read()).toEqual([renamed, second]);
    expect(open(source, linesOf("1")).first).toEqual([sold, line("c"), line("b")]);

    // Other rows under it take their place, and so does giving every row again.
    source.updateRows(orders, [{ kind: "replace", node: order("1", [line("z")]) }]);
    expect(open(source, linesOf("1")).first).toEqual([line("z")]);
    source.updateRows(linesOf("2"), [{ kind: "remove", rowKey: "a" }]);
    expect(open(source, linesOf("2")).first).toEqual([]);
    source.replaceRows([first, second]);
    expect(open(source, linesOf("1")).first).toEqual([line("a"), line("b")]);
    expect(open(source, linesOf("2")).first).toEqual([line("a")]);
  });

  it("keeps an update two levels down when the rows above it change, until the host gives other rows there", () => {
    const shipment = (rowKey: string, status: string): RowNode => ({
      rowKey,
      levelName: "shipments",
      values: { status },
    });
    const beans: RowNode = { ...line("beans"), childLevels: { shipments: [shipment("s1", "packed")] } };
    const first = order("1", [beans]);
    const source = createInMemoryDataSource([first]);
    const shipments = LevelPath.child(linesOf("1"), "beans", "shipments");
    source.updateRows(shipments, [{ kind: "replace", node: shipment("s1", "sent") }]);

    source.updateRows(linesOf("1"), [{ kind: "replace", node: { ...beans, values: { qty: 2 } } }]);
    source.updateRows(orders, [{ kind: "replace", node: { ...first, values: { total: 40 } } }]);
    expect(open(source, shipments).first).toEqual([shipment("s1", "sent")]);

    const delivered = { ...beans, childLevels: { shipments: [shipment("s1", "delivered")] } };
    source.updateRows(orders, [{ kind: "replace", node: order("1", [delivered]) }]);
    expect(open(source, shipments).first).toEqual([shipment("s1", "delivered")]);
  });

  it("says which of the rows it updates have other child-level lists, and looks at no other row to find out", () => {
    let childLevelsReadCount = 0;
    const watched = (rowKey: string, values: RowNode["values"], lines: readonly RowNode[]): RowNode => ({
      ...order(rowKey),
      values,
      get childLevels() {
        childLevelsReadCount++;
        return { lines };
      },
    });
    const lines = [line("a")];
    const keys = Array.from({ length: 500 }, (_, i) => `${i}`);
    const source = createInMemoryDataSource(keys.map((key) => watched(key, {}, lines)));
    const update = (path: LevelPath, ...updates: NodeUpdate[]) => source.updateRows(path, updates);
    for (const key of keys) update(linesOf(key), { kind: "insert", node: line("b") });
    const notify = vi.fn<(change: OutsideRowsChange) => void>();
    source.subscribeRowsChanged!(notify);

    childLevelsReadCount = 0;
    update(orders, { kind: "replace", node: watched("7", { total: 1 }, lines) });
    update(linesOf("8"), { kind: "replace", node: { ...line("a"), values: { qty: 2 } } });
    update(orders, { kind: "remove", rowKey: "9" });
    update(orders, { kind: "insert", node: order("9") }, { kind: "replace", node: watched("10", {}, [line("c")]) });
    expect(childLevelsReadCount).toBeLessThan(20);
    expect(notify.mock.calls).toEqual([
      [{ path: orders }],
      [{ path: linesOf("8") }],
      [{ path: orders }],
      [{ path: orders, changedUnderRowKeys: ["9", "10"] }],
    ]);
  });

  it("refuses an update it cannot make, and then makes none of those given with it", () => {
    const source = createInMemoryDataSource([order("1", [line("a")])]);
    const add: NodeUpdate = { kind: "insert", node: line("b") };
    expect(() => source.updateRows(linesOf("1"), [add, { kind: "remove", rowKey: "z" }])).toThrow(/"z".*no row/);
    expect(() => source.updateRows(linesOf("1"), [add, add])).toThrow(/"b".*already/);
    expect(() => source.updateRows(linesOf("9"), [add])).toThrow(/no row above/);
    expect(open(source, linesOf("1")).first).toEqual([line("a")]);
  });

  const set = (rowKey: string, colId: string, value: unknown): CommitOperation => ({
    kind: "set",
    rowKey,
    colId,
    value,
    valuesBefore: {},
  });

  it("saves what a grid commits, answers with the row it then has, and says once that the level changed", () => {
    const source = createInMemoryDataSource([
      { ...order("1", [line("a")]), values: { status: "open", total: 40 } },
      order("2"),
    ]);
    const notify = vi.fn<(change: OutsideRowsChange) => void>();
    source.subscribeRowsChanged!(notify);

    expect(source.commit(orders, [set("1", "status", "shipped"), set("1", "total", 50)])).toEqual([
      { kind: "saved", value: { values: { status: "shipped", total: 40 } } },
      { kind: "saved", value: { values: { status: "shipped", total: 50 } } },
    ]);
    expect(open(source, orders).first[0].values).toEqual({ status: "shipped", total: 50 });
    expect(open(source, linesOf("1")).first).toEqual([line("a")]);
    expect(notify.mock.calls).toEqual([[{ path: orders }]]);

    expect(source.commit(linesOf("1"), [{ kind: "remove", rowKey: "a" }])).toEqual([{ kind: "saved" }]);
    expect(open(source, linesOf("1")).first).toEqual([]);
  });

  /** The keys of the rows that `inserts` were saved as, in the lines of order 1. */
  const keysOfSaved = (source: InMemoryDataSource, inserts: readonly CommitOperation[]) =>
    source.commit(linesOf("1"), inserts).map((result) => result.kind === "saved" && result.value!.node!.rowKey);

  it("saves each new row at the end of its level under a key of its own, which no row there has", () => {
    const source = createInMemoryDataSource([order("1", [line("new-1"), line("a")])]);
    const tea: CommitOperation = { kind: "insert", values: { sku: "TEA", parentKey: "p" }, variant: "gift" };
    // Alike, as from two grids on the source that each made its first new row, or one that was mounted again.
    const [first] = keysOfSaved(source, [tea]);
    const [second] = keysOfSaved(source, [tea]);
    const saved = { levelName: "lines", values: tea.values, variant: "gift" };
    expect(open(source, linesOf("1")).first).toEqual([
      line("new-1"),
      line("a"),
      { ...saved, rowKey: first },
      { ...saved, rowKey: second },
    ]);
    expect(new Set(["new-1", "a", first, second]).size).toBe(4);
  });

  it("saves the new rows of one commit in their order, each under its own key, and removes many rows by one", () => {
    const source = createInMemoryDataSource([order("1", [line("a")])]);
    const keys = keysOfSaved(source, [
      { kind: "insert", values: { sku: "TEA" } },
      { kind: "insert", values: { sku: "MILK" } },
    ]) as string[];
    const rowKeysLeft = () => open(source, linesOf("1")).first.map(({ rowKey }) => rowKey);
    expect(new Set(keys).size).toBe(2);
    expect(rowKeysLeft()).toEqual(["a", ...keys]);
    source.commit(
      linesOf("1"),
      ["a", keys[1]].map((rowKey) => ({ kind: "remove", rowKey })),
    );
    expect(rowKeysLeft()).toEqual([keys[0]]);
  });

  it("saves a new row under the key the host makes, and refuses it when that is taken", () => {
    const source = createInMemoryDataSource([order("1", [line("a")])], {
      createRowKey: (path, { sku }) => `${LevelPath.levelName(path)}-${String(sku)}`,
    });
    const tea: CommitOperation = { kind: "insert", values: { sku: "TEA" } };
    expect(keysOfSaved(source, [tea])).toEqual(["lines-TEA"]);
    expect(source.commit(linesOf("1"), [tea])).toMatchObject([{ kind: "refused" }]);
    expect(open(source, linesOf("1")).first).toHaveLength(2);
  });

  it("refuses a change it cannot save, and saves the others it was given with", () => {
    const source = createInMemoryDataSource([order("1")]);
    const notify = vi.fn<(change: OutsideRowsChange) => void>();
    source.subscribeRowsChanged!(notify);
    const statusesOf = (path: LevelPath, operations: readonly CommitOperation[]) =>
      source.commit(path, operations).map(({ kind }) => kind);

    expect(statusesOf(orders, [set("9", "status", "shipped")])).toEqual(["refused"]);
    expect(statusesOf(linesOf("9"), [set("a", "sku", "TEA")])).toEqual(["refused"]);
    expect(notify).not.toHaveBeenCalled();
    expect(statusesOf(orders, [{ kind: "remove", rowKey: "9" }, set("1", "status", "shipped")])).toEqual([
      "refused",
      "saved",
    ]);
    expect(open(source, orders).first).toEqual([{ ...order("1"), values: { status: "shipped" } }]);
  });
});

describe("the in-memory data source asked with a query", () => {
  const compareText = (a: unknown, b: unknown) => String(a).localeCompare(String(b));
  const compareNumbers = (a: unknown, b: unknown) => (a as number) - (b as number);
  const columns: readonly QueryColumn[] = [
    { id: "customer", compare: compareText, filter: createColumnFilter({ type: "text", format: String }) },
    { id: "amount", compare: compareNumbers, filter: createColumnFilter({ type: "number", format: String }) },
    // Orders of one day are sorted by the time they came in, which no column shows.
    {
      id: "date",
      sortKeys: [
        { field: "date", compare: compareText },
        { field: "sequence", compare: compareNumbers },
      ],
    },
    { id: "note" },
  ];
  const sale = (rowKey: string, customer: string, amount: number): RowNode => ({
    rowKey,
    levelName: "orders",
    values: { customer, amount },
  });
  const sales = [sale("1", "Bo", 20), sale("2", "Al", 10), sale("3", "Bo", 30), sale("4", "Al", 40)];
  const total: RowNode = { rowKey: "total", levelName: "orders", kind: "summary", values: { customer: "Total" } };
  const createSource = (rows: readonly RowNode[]) => createInMemoryDataSource(rows, { columns: { orders: columns } });
  const fetchKeys = (source: InMemoryDataSource, query: Query) =>
    answeredNodes(source.fetch({ path: orders, query })).map(({ rowKey }) => rowKey);

  it("sorts by the first entry of the sort, and rows equal in it by the next, each in its own direction", () => {
    const source = createSource(sales);
    const sortBy = (customer: "ascending" | "descending", amount: "ascending" | "descending") =>
      fetchKeys(source, {
        sort: [
          { colId: "customer", direction: customer },
          { colId: "amount", direction: amount },
        ],
      });
    expect(sortBy("ascending", "ascending")).toEqual(["2", "4", "1", "3"]);
    expect(sortBy("ascending", "descending")).toEqual(["4", "2", "3", "1"]);
    expect(sortBy("descending", "ascending")).toEqual(["1", "3", "2", "4"]);
    expect(sortBy("descending", "descending")).toEqual(["3", "1", "4", "2"]);
    expect(fetchKeys(source, {})).toEqual(["1", "2", "3", "4"]);
  });

  it("sorts by the sort keys of a column, all of them in the direction of the sort", () => {
    const dated = (rowKey: string, date: string, sequence: number): RowNode => ({
      ...order(rowKey),
      values: { date, sequence },
    });
    const source = createSource([
      dated("1", "2026-03-02", 1),
      dated("2", "2026-03-01", 2),
      dated("3", "2026-03-01", 1),
    ]);
    expect(fetchKeys(source, { sort: [{ colId: "date", direction: "ascending" }] })).toEqual(["3", "2", "1"]);
    expect(fetchKeys(source, { sort: [{ colId: "date", direction: "descending" }] })).toEqual(["1", "2", "3"]);
  });

  it("answers with the rows that match the filter, and keeps a total below them", () => {
    const source = createSource([...sales, total]);
    const filter = { conditions: [{ colId: "amount", operator: "gte", value: 20 }], search: "bo" } as const;
    expect(fetchKeys(source, { filter })).toEqual(["1", "3", "total"]);
    expect(fetchKeys(source, { filter, sort: [{ colId: "amount", direction: "descending" }] })).toEqual([
      "3",
      "1",
      "total",
    ]);
  });

  it("throws and names the column for a sort with no comparison, and for a filter that does not suit its column", () => {
    const source = createSource(sales);
    const sortBy = (colId: string) => () => fetchKeys(source, { sort: [{ colId, direction: "ascending" }] });
    expect(sortBy("note")).toThrow(/"note".*`compare` or `sortKeys`/);
    expect(sortBy("weight")).toThrow(/"weight"/);
    const condition = { colId: "weight", operator: "isnull" } as const;
    expect(() => fetchKeys(source, { filter: { conditions: [condition], search: null } })).toThrow(/"weight"/);
  });

  it("throws for a search in a level that it was given no columns for, where no row could match", () => {
    const source = createInMemoryDataSource(sales);
    expect(() => fetchKeys(source, { filter: { conditions: [], search: "bo" } })).toThrow(/"orders".*`columns`/);
  });

  it("gives the same order after each change as a source that sorts the changed rows for the first time", () => {
    const source = createSource([...sales, total]);
    const query: Query = {
      filter: { conditions: [{ colId: "amount", operator: "gte", value: 20 }], search: null },
      sort: [{ colId: "amount", direction: "ascending" }],
    };
    const expectFreshOrder = (rowKeys: readonly string[]) => {
      expect(fetchKeys(source, query)).toEqual(rowKeys);
      expect(fetchKeys(createSource(open(source, orders).first), query)).toEqual(rowKeys);
    };
    const setAmount = (rowKey: string, value: number): CommitOperation => ({
      kind: "set",
      rowKey,
      colId: "amount",
      value,
      valuesBefore: {},
    });
    expectFreshOrder(["1", "3", "4", "total"]);
    source.commit(orders, [setAmount("1", 35)]);
    expectFreshOrder(["3", "1", "4", "total"]);
    source.commit(orders, [setAmount("3", 5), setAmount("2", 50)]);
    expectFreshOrder(["1", "4", "2", "total"]);
    source.updateRows(orders, [
      { kind: "insert", node: sale("5", "Cy", 45) },
      { kind: "remove", rowKey: "1" },
    ]);
    expectFreshOrder(["4", "5", "2", "total"]);
    source.replaceRows([sale("6", "Di", 60), ...sales]);
    expectFreshOrder(["1", "3", "4", "6"]);
  });

  it("sorts a long list again after a save by placing only the saved row", () => {
    const compare = vi.fn(compareNumbers);
    const rows = Array.from({ length: 2000 }, (_, i) => sale(`${i}`, "Al", (i * 7919) % 2003));
    const source = createInMemoryDataSource(rows, { columns: { orders: [{ id: "amount", compare }] } });
    const query: Query = { sort: [{ colId: "amount", direction: "ascending" }] };
    source.fetch({ path: orders, query });
    source.updateRows(orders, [{ kind: "replace", node: sale("7", "Al", -1) }]);
    compare.mockClear();
    expect(fetchKeys(source, query)[0]).toBe("7");
    expect(compare.mock.calls.length).toBeLessThan(100);
  });
});
