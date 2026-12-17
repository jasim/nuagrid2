import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryDataSource, type DataSource, type FetchAnswer } from "../core/data-source";
import { childPath, createEntityRowId, pathKey, rootPath, type GridPath, type OutsideRowsChange, type TreeNode } from "../core/shared";
import { rowsBetween } from "../core/level-rows";
import { arrangeNodes, createNodeTable, nodeCount, scanNodes, updateNodes, type NodeTable } from "../core/node-table";
import { topics } from "../selectors";
import { createGridRuntime } from "./index";

const schema = {
  rootLevel: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const line: TreeNode = { rowKey: "a", levelName: "lines", values: { sku: "BEAN" } };
const order: TreeNode = {
  rowKey: "1",
  levelName: "orders",
  values: { customer: "Northwind" },
  children: { lines: [line] },
};
const orders = rootPath("orders");
const lines = childPath(orders, "1", "lines");
const orderId = createEntityRowId(orders, "1");

/** A data source that answers when the test says so, as one over a server does when the server does. */
function remoteDataSource() {
  const requests: {
    readonly path: GridPath;
    readonly signal: AbortSignal;
    readonly resolve: (answer: FetchAnswer) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];
  const open: string[] = [];
  let notify: ((change: OutsideRowsChange) => void) | null = null;
  const dataSource: DataSource = {
    level(path) {
      open.push(pathKey(path));
      return {
        fetch: (signal) => new Promise((resolve, reject) => requests.push({ path, signal, resolve, reject })),
        dispose: () => void open.splice(open.indexOf(pathKey(path)), 1),
      };
    },
    subscribeRowsChanged(listener) {
      notify = listener;
      return () => {
        notify = null;
      };
    },
  };
  return { dataSource, requests, open, changed: (path: GridPath) => notify?.({ path }), isListening: () => notify !== null };
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

const reportError = vi.fn<(error: unknown) => void>();
beforeEach(() => {
  reportError.mockClear();
  vi.stubGlobal("reportError", reportError);
});
afterEach(() => void vi.unstubAllGlobals());

describe("a data source of the host's that sorts its rows in a node table", () => {
  it("moves a row only when its place changes, and otherwise tells of its values alone", () => {
    const priced = (rowKey: string, total: number): TreeNode => ({ rowKey, levelName: "orders", values: { total } });
    const made = createNodeTable([priced("1", 30), priced("2", 10), priced("3", 20)]);
    if (!made.ok) throw new Error(made.problem);
    let table = made.table;
    let order = byTotal(table);
    let notify = (_change: OutsideRowsChange) => {};

    function byTotal(of: NodeTable): Uint32Array {
      const totals = new Float64Array(nodeCount(of));
      scanNodes(of, (nodes, firstPosition) =>
        nodes.forEach((node, index) => void (totals[firstPosition + index] = node.values.total as number)),
      );
      return Uint32Array.from(totals.keys()).sort((a, b) => totals[a] - totals[b] || a - b);
    }
    function setTotal(rowKey: string, total: number) {
      const next = updateNodes(table, [{ do: "replace", node: priced(rowKey, total) }]);
      if (!next.ok) throw new Error(next.problem);
      table = next.table;
      const sorted = byTotal(table);
      if (sorted.some((position, index) => position !== order[index])) order = sorted;
      notify({ path: orders });
    }

    const runtime = createGridRuntime({
      schema: { rootLevel: "orders", levels: { orders: { columns: [{ id: "total" }], childLevels: [] } } },
      dataSource: {
        level: () => ({ fetch: () => ({ nodes: arrangeNodes(table, order) }) }),
        subscribeRowsChanged(listener) {
          notify = listener;
          return () => {};
        },
      },
    });
    const { rootLevelId } = runtime.read(topics.grid());
    const totals = () => rowsBetween(runtime.read(topics.rows(rootLevelId))!, 0, 3).map((row) => row!.values.total);
    const onOrder = vi.fn();
    const onOtherRow = vi.fn();
    runtime.subscribe(topics.sequence(rootLevelId), onOrder);
    runtime.subscribe(topics.row(rootLevelId, createEntityRowId(orders, "1")), onOtherRow);
    expect(totals()).toEqual([10, 20, 30]);

    setTotal("3", 25);
    expect(totals()).toEqual([10, 25, 30]);
    expect(onOrder).not.toHaveBeenCalled();

    setTotal("3", 5);
    expect(totals()).toEqual([5, 10, 30]);
    expect(onOrder).toHaveBeenCalledTimes(1);
    expect(onOtherRow).not.toHaveBeenCalled();
  });
});

describe("a grid over rows in memory", () => {
  it("has the rows of every open level when it is made, and new ones when the host replaces them", () => {
    const source = createInMemoryDataSource([order]);
    const runtime = createGridRuntime({ schema, dataSource: source });
    const { rootLevelId } = runtime.read(topics.grid());
    const detail = () => runtime.read(topics.row(rootLevelId, orderId))!.details[0].id;
    expect(rowsBetween(runtime.read(topics.rows(detail()))!, 0, 1)[0]!.values.sku).toBe("BEAN");

    const onLevel = vi.fn();
    runtime.subscribe(topics.level(detail()), onLevel);
    source.replaceRows([{ ...order, children: { lines: [line, { ...line, rowKey: "b" }] } }]);
    expect(runtime.read(topics.level(detail()))).toMatchObject({ status: "ready", rowCount: 2 });
    // Told once, of the rows, and not of a refresh that was over before anyone could see it.
    expect(onLevel).toHaveBeenCalledTimes(1);
  });

  it("can be shared by two grids, and outlives either", () => {
    const source = createInMemoryDataSource([order]);
    const [first, second] = [0, 1].map(() => createGridRuntime({ schema, dataSource: source }));
    first.dispose();
    source.replaceRows([]);
    expect(second.read(topics.level(second.read(topics.grid()).rootLevelId))?.rowCount).toBe(0);
  });
});

describe("a grid over a source that answers later", () => {
  it("loads level by level, and tells those who listen as each answer comes", async () => {
    const { dataSource, requests } = remoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource });
    const { rootLevelId } = runtime.read(topics.grid());
    const statuses: unknown[] = [];
    const root = topics.level(rootLevelId);
    runtime.subscribe(root, () => statuses.push(runtime.getSnapshot(root)?.status));
    expect(runtime.getSnapshot(root)?.status).toBe("initialLoading");

    requests[0].resolve({ nodes: [order] });
    await settled();
    expect(statuses).toEqual(["ready"]);
    expect(requests.map(({ path }) => path)).toEqual([orders, lines]);

    const [detail] = runtime.read(topics.row(rootLevelId, orderId))!.details;
    expect(runtime.read(topics.level(detail.id))?.status).toBe("initialLoading");
    requests[1].resolve({ nodes: [line] });
    await settled();
    expect(runtime.read(topics.level(detail.id))).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("aborts a fetch that is replaced, and shows the later answer whichever comes last", async () => {
    const { dataSource, requests } = remoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, defaultExpanded: "none" });
    runtime.dispatch({ do: "refetch", levelId: runtime.read(topics.grid()).rootLevelId });
    expect(requests.map(({ signal }) => signal.aborted)).toEqual([true, false]);

    requests[1].resolve({ nodes: [order] });
    await settled();
    requests[0].resolve({ nodes: [] });
    await settled();
    expect(runtime.read(topics.level(runtime.read(topics.grid()).rootLevelId))?.rowCount).toBe(1);
  });

  it("shows rows that change faster than they can be fetched, one fetch after another", async () => {
    const { dataSource, requests, changed } = remoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, defaultExpanded: "none" });
    const root = topics.level(runtime.read(topics.grid()).rootLevelId);
    for (let count = 1; count <= 3; count++) {
      changed(orders);
      changed(orders);
      expect(requests).toHaveLength(count);
      requests[count - 1].resolve({ nodes: Array.from({ length: count }, (_, key) => ({ ...order, rowKey: `${key}` })) });
      await settled();
      expect(runtime.read(root)).toMatchObject({ status: "refreshing", rowCount: count });
    }
    expect(requests.some(({ signal }) => signal.aborted)).toBe(false);

    requests[3].resolve({ nodes: [order] });
    await settled();
    expect(runtime.read(root)).toMatchObject({ status: "ready", rowCount: 1 });
    expect(requests).toHaveLength(4);
  });

  it("lets go of a level when its row collapses, and of everything when it is disposed", async () => {
    const { dataSource, requests, open, isListening } = remoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource });
    requests[0].resolve({ nodes: [order] });
    await settled();
    expect(open).toEqual([pathKey(orders), pathKey(lines)]);

    const levelId = runtime.read(topics.grid()).rootLevelId;
    runtime.dispatch({ do: "setDetailsExpanded", levelId, rowId: orderId, expanded: false });
    expect(requests[1].signal.aborted).toBe(true);
    expect(open).toEqual([pathKey(orders)]);

    runtime.dispatch({ do: "refetch", levelId });
    runtime.dispose();
    expect(requests[2].signal.aborted).toBe(true);
    expect(open).toEqual([]);
    expect(isListening()).toBe(false);
  });
});

describe("a source that fails", () => {
  const fails = (how: string): DataSource => ({
    level() {
      if (how === "level throws") throw new Error(how);
      return {
        fetch() {
          if (how === "fetch throws") throw new Error(how);
          if (how === "fetch rejects") return Promise.reject(new Error(how));
          return undefined as never;
        },
        dispose() {
          throw new Error("dispose throws");
        },
      };
    },
  });

  it.each(["level throws", "fetch throws", "fetch rejects", "no answer"])(
    "does not throw into the host when %s: the level shows it and the host is told once",
    async (how) => {
      const runtime = createGridRuntime({ schema, dataSource: fails(how) });
      await settled();
      const view = runtime.read(topics.level(runtime.read(topics.grid()).rootLevelId))!;
      expect(view.status).toBe("initialError");
      if (how !== "no answer") expect(view.error?.message).toBe(how);
      expect(reportError).toHaveBeenCalledExactlyOnceWith(view.error);
      expect(() => runtime.dispose()).not.toThrow();
    },
  );

  it("loads when it is fetched again after the data source could not give the level", () => {
    const source = createInMemoryDataSource([order]);
    let isDown = true;
    const level = vi.fn<DataSource["level"]>((path) => {
      if (isDown) throw new Error("down");
      return source.level(path);
    });
    const runtime = createGridRuntime({ schema, dataSource: { level }, defaultExpanded: "none" });
    const { rootLevelId } = runtime.read(topics.grid());
    const retry = () => runtime.dispatch({ do: "refetch", levelId: rootLevelId });

    retry();
    expect(runtime.read(topics.level(rootLevelId))?.status).toBe("initialError");
    expect(level).toHaveBeenCalledTimes(2);

    isDown = false;
    retry();
    expect(runtime.read(topics.level(rootLevelId))).toMatchObject({ status: "ready", rowCount: 1, error: undefined });
  });

  it("shows its rows, and tells the host, when it cannot be listened to", () => {
    const error = new Error("no socket");
    const dataSource: DataSource = {
      ...createInMemoryDataSource([order]),
      subscribeRowsChanged() {
        throw error;
      },
    };
    const runtime = createGridRuntime({ schema, dataSource });
    expect(runtime.read(topics.level(runtime.read(topics.grid()).rootLevelId))?.status).toBe("ready");
    expect(reportError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("stops the grid, and what it had running, when reading a row throws", async () => {
    const bug = new Error("a getter");
    const trap = {
      get rowKey(): string {
        throw bug;
      },
    };
    const { dataSource, requests, open } = remoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource });
    requests[0].resolve({ nodes: [trap as TreeNode] });
    await settled();
    expect(runtime.read(topics.grid()).life).toBe("faulted");
    expect(reportError).toHaveBeenCalledExactlyOnceWith(bug);
    expect(open).toEqual([]);
  });
});
