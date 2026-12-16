import { describe, expect, it, vi } from "vitest";
import { childPath, rootPath, type GridPath, type TreeNode } from "../shared";
import { createInMemoryDataSource, type InMemoryDataSource } from "./index";

const line = (rowKey: string): TreeNode => ({ rowKey, levelName: "lines", values: {} });
const order = (rowKey: string, lines?: readonly TreeNode[]): TreeNode => ({
  rowKey,
  levelName: "orders",
  values: {},
  ...(lines ? { children: { lines } } : {}),
});

const orders = rootPath("orders");
const linesOf = (rowKey: string) => childPath(orders, rowKey, "lines");
const { signal } = new AbortController();

/** Opens a level as a grid does, and reads its rows. */
function open(source: InMemoryDataSource, path: GridPath) {
  const level = source.level(path);
  const read = () => (level.fetch(signal) as { nodes: readonly TreeNode[] }).nodes;
  return { level, read, first: read() };
}

describe("createInMemoryDataSource", () => {
  it("answers each level with the rows the host put there", () => {
    const rows = [order("1", [line("a"), line("b")]), order("2")];
    const source = createInMemoryDataSource(rows);
    expect(open(source, orders).first).toBe(rows);
    expect(open(source, linesOf("1")).first).toBe(rows[0].children!.lines);
    expect(open(source, linesOf("2")).first).toEqual([]);
    expect(open(source, linesOf("9")).first).toEqual([]);
  });

  it("takes one child row given without a list", () => {
    const source = createInMemoryDataSource([{ ...order("1"), children: { lines: line("a") } }]);
    expect(open(source, linesOf("1")).first).toEqual([line("a")]);
  });

  it("names only the open levels whose rows are another list, after all the rows are replaced", () => {
    const [first, second, third, gone] = ["1", "2", "3", "4"].map((key) => order(key, [line("a")]));
    const source = createInMemoryDataSource([first, second, third, gone]);
    const root = open(source, orders);
    const linesOfFirst = open(source, linesOf("1"));
    open(source, linesOf("2"));
    open(source, linesOf("4"));
    open(source, linesOf("3")).level.dispose!();
    const notify = vi.fn<(path: GridPath) => void>();
    const stop = source.subscribeRowsChanged!(notify);

    const renamed = { ...second, values: { customer: "Contoso" } };
    const next = [order("1", [line("a"), line("b")]), renamed, order("3", [])];
    source.replaceRows(next);
    expect(notify.mock.calls).toEqual([[orders], [linesOf("1")]]);
    expect(root.read()).toBe(next);
    expect(linesOfFirst.read()).toHaveLength(2);

    source.replaceRows(next);
    expect(notify).toHaveBeenCalledTimes(2);
    stop();
    source.replaceRows([]);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
