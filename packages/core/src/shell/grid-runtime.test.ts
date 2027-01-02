import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyCommand } from "../../testing/customers-and-orders";
import { createInMemoryDataSource, cutPage, type DataSource, type FetchAnswer } from "../core/data-source";
import { LevelPath, RowId, type CellActivationContext, type OutsideRowsChange, type RowNode } from "../core/shared";
import { ListedRows } from "../core/listed-rows";
import { NodeArrangement, NodeTable } from "../core/node-table";
import { topics } from "../selectors";
import { createGridRuntime } from "./index";

const schema = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "sku" }], childLevels: [] },
  },
};
const line: RowNode = { rowKey: "a", levelName: "lines", values: { sku: "BEAN" } };
const order: RowNode = {
  rowKey: "1",
  levelName: "orders",
  values: { customer: "Northwind" },
  childLevels: { lines: [line] },
};
const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "1", "lines");
const orderId = RowId.createForEntity(orders, "1");

/** A data source that answers when the test says so, as one over a server does when the server does. */
function createRemoteDataSource() {
  const requests: {
    readonly path: LevelPath;
    readonly signal: AbortSignal;
    readonly resolve: (answer: FetchAnswer) => void;
    readonly reject: (error: unknown) => void;
  }[] = [];
  let notify: ((change: OutsideRowsChange) => void) | null = null;
  const dataSource: DataSource = {
    fetch: ({ path }, signal) => new Promise((resolve, reject) => requests.push({ path, signal, resolve, reject })),
    subscribeRowsChanged(listener) {
      notify = listener;
      return () => {
        notify = null;
      };
    },
  };
  return { dataSource, requests, changed: (path: LevelPath) => notify?.({ path }), isListening: () => notify !== null };
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

const reportError = vi.fn<(error: unknown) => void>();
beforeEach(() => {
  reportError.mockClear();
  vi.stubGlobal("reportError", reportError);
});
afterEach(() => void vi.unstubAllGlobals());

describe("a data source of the host's that sorts its rows in a node table", () => {
  it("wakes only who shows what changed, and moves an edited row when the rows are arranged again", () => {
    const priced = (rowKey: string, total: number): RowNode => ({ rowKey, levelName: "orders", values: { total } });
    const made = NodeTable.create([priced("1", 30), priced("2", 10), priced("3", 20)]);
    if (!made.ok) throw new Error(made.problem);
    let table = made.table;
    let arrangement = NodeArrangement.arrange(table, {
      compare: (a, b) => (a.values.total as number) - (b.values.total as number),
    });
    let notify = (_change: OutsideRowsChange) => {};

    function setTotal(rowKey: string, total: number) {
      const next = NodeTable.update(table, [{ kind: "replace", node: priced(rowKey, total) }]);
      if (!next.ok) throw new Error(next.problem);
      table = next.table;
      arrangement = NodeArrangement.replaceTableHoldingRowsInPlace(arrangement, table);
      notify({ path: orders });
    }
    function sortAgain() {
      arrangement = NodeArrangement.rearrange(arrangement, table);
      notify({ path: orders });
    }

    const runtime = createGridRuntime({
      schema: { rootLevelName: "orders", levels: { orders: { columns: [{ id: "total" }], childLevels: [] } } },
      dataSource: {
        fetch: () => ({ nodes: arrangement }),
        subscribeRowsChanged(listener) {
          notify = listener;
          return () => {};
        },
      },
    });
    const totals = () =>
      ListedRows.between(runtime.read(topics.listedRows(orders))!, 0, 3).map((row) => row!.values.total);
    const onOrder = vi.fn();
    const onOtherRow = vi.fn();
    runtime.subscribe(topics.rowSequence(orders), onOrder);
    runtime.subscribe(topics.row(RowId.createForEntity(orders, "1")), onOtherRow);
    expect(totals()).toEqual([10, 20, 30]);

    setTotal("3", 5);
    expect(totals()).toEqual([10, 5, 30]);
    expect(onOrder).not.toHaveBeenCalled();

    sortAgain();
    expect(totals()).toEqual([5, 10, 30]);
    expect(onOrder).toHaveBeenCalledTimes(1);

    sortAgain();
    expect(onOrder).toHaveBeenCalledTimes(1);
    expect(onOtherRow).not.toHaveBeenCalled();
  });
});

describe("refetchImmediate of the lines of an order that was never expanded", () => {
  it("requests them, ends ready with the order still collapsed, and leaves nothing to request when it is expanded", async () => {
    const { dataSource, requests } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource });
    requests[0].resolve({ nodes: [order] });
    await settled();

    const loaded = runtime.refetchImmediate(lines);
    expect(requests.map(({ path }) => path)).toEqual([orders, lines]);
    requests[1].resolve({ nodes: [line] });
    expect(await loaded).toEqual({ ok: true, outcome: "ready" });
    expect(runtime.read(topics.row(orderId))).toMatchObject({ isDetailsExpanded: false, detailPaths: [] });

    runtime.dispatch({ do: "setDetailsExpanded", rowId: orderId, isExpanded: true });
    await settled();
    expect(runtime.read(topics.row(orderId))?.detailPaths).toEqual([lines]);
    expect(runtime.read(topics.level(lines))).toMatchObject({ status: "ready", rowCount: 1 });
    expect(requests).toHaveLength(2);
    runtime.dispose();
  });

  it("requests nothing for an order the grid does not list", async () => {
    const { dataSource, requests } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource });
    requests[0].resolve({ nodes: [order] });
    await settled();
    expect(await runtime.refetchImmediate(LevelPath.child(orders, "99", "lines"))).toEqual({
      ok: false,
      refusal: { why: "noSuchRow" },
    });
    expect(requests).toHaveLength(1);
    runtime.dispose();
  });
});

describe("a grid over rows in memory", () => {
  it("has the rows of every open level when it is made, and new ones when the host replaces them", () => {
    const source = createInMemoryDataSource([order]);
    const runtime = createGridRuntime({ schema, dataSource: source, areDetailsExpandedByDefault: true });
    const detail = () => runtime.read(topics.row(orderId))!.detailPaths[0];
    expect(ListedRows.between(runtime.read(topics.listedRows(detail()))!, 0, 1)[0]!.values.sku).toBe("BEAN");

    const onLevel = vi.fn();
    runtime.subscribe(topics.level(detail()), onLevel);
    source.replaceRows([{ ...order, childLevels: { lines: [line, { ...line, rowKey: "b" }] } }]);
    expect(runtime.read(topics.level(detail()))).toMatchObject({ status: "ready", rowCount: 2 });
    // Told once, of the rows, and not of a refresh that was over before anyone could see it.
    expect(onLevel).toHaveBeenCalledTimes(1);
  });

  it("sees rows that change right after it starts, and fetches them again", () => {
    const source = createInMemoryDataSource([order]);
    const fetch = vi.fn<DataSource["fetch"]>((request, signal) => source.fetch(request, signal));
    const runtime = createGridRuntime({ schema, dataSource: { ...source, fetch }, areDetailsExpandedByDefault: true });
    const fetchesAtStart = fetch.mock.calls.length;

    source.updateRows(orders, [{ kind: "insert", node: { ...order, rowKey: "2" } }]);
    expect(fetch.mock.calls.length).toBeGreaterThan(fetchesAtStart);
    expect(runtime.read(topics.level(orders))).toMatchObject({ status: "ready", rowCount: 2 });
  });

  it("shows new rows two levels down, whether the host reloads everything or updates one order", () => {
    const createOrderWithShipment = (status: string): RowNode => {
      const shipment: RowNode = { rowKey: "s1", levelName: "shipments", values: { status } };
      return { ...order, childLevels: { lines: [{ ...line, childLevels: { shipments: [shipment] } }] } };
    };
    const { levels } = schema;
    const nested = {
      rootLevelName: "orders",
      levels: {
        ...levels,
        lines: { ...levels.lines, childLevels: ["shipments"] },
        shipments: { columns: [{ id: "status" }], childLevels: [] },
      },
    };
    const source = createInMemoryDataSource([createOrderWithShipment("packed")]);
    const runtime = createGridRuntime({ schema: nested, dataSource: source, areDetailsExpandedByDefault: true });
    const shipments = LevelPath.child(LevelPath.child(orders, order.rowKey, "lines"), line.rowKey, "shipments");
    const listedStatus = () => ListedRows.between(runtime.read(topics.listedRows(shipments))!, 0, 1)[0].values.status;
    expect(listedStatus()).toBe("packed");

    source.replaceRows([createOrderWithShipment("sent")]);
    expect(listedStatus()).toBe("sent");
    source.updateRows(orders, [{ kind: "replace", node: createOrderWithShipment("delivered") }]);
    expect(listedStatus()).toBe("delivered");
  });

  it("saves a cell written in one grid, and another grid over the rows shows it", () => {
    const source = createInMemoryDataSource([order]);
    const [first, second] = [0, 1].map(() => createGridRuntime({ schema, dataSource: source }));
    const cells = [{ rowKey: "1", colId: "customer", value: "Contoso" }];
    expect(first.writeCells(orders, cells)).toEqual({ ok: true });
    expect(first.read(topics.grid()).hasUnfinishedWrites).toBe(false);
    for (const runtime of [first, second])
      expect(runtime.read(topics.cell(orderId, "customer"))?.value).toBe("Contoso");
  });

  it("moves the row of a sorted list whose cell is saved, within the one call, and draws the cell once and never as being saved", () => {
    const priced = (rowKey: string, total: number): RowNode => ({ rowKey, levelName: "orders", values: { total } });
    const source = createInMemoryDataSource([priced("1", 10), priced("2", 20), priced("3", 30)], {
      columns: { orders: [{ id: "total", compare: (a, b) => Number(a) - Number(b) }] },
    });
    const fetch = vi.fn<typeof source.fetch>((request, signal) => source.fetch(request, signal));
    const runtime = createGridRuntime({
      schema: {
        rootLevelName: "orders",
        levels: { orders: { columns: [{ id: "total", edit: { startsOn: [] } }], childLevels: [] } },
      },
      dataSource: { ...source, fetch },
    });
    void runtime.setQuery(orders, { sort: [{ colId: "total", direction: "ascending" }] });
    const listed = () =>
      ListedRows.between(runtime.read(topics.listedRows(orders))!, 0, 3).map(({ id }) => RowId.rowKey(id));
    runtime.openEdit({ kind: "enter" }, { rowId: orderId, colId: "total" });
    const { editId } = runtime.read(topics.cell(orderId, "total"))!.edit!;
    fetch.mockClear();
    const drawn: unknown[] = [];
    runtime.subscribe(topics.cell(orderId, "total"), () => {
      const { value, writeState } = runtime.getSnapshot(topics.cell(orderId, "total"))!;
      drawn.push([value, writeState, listed()]);
    });

    expect(runtime.commitEdit(editId, 25, "down")).toMatchObject({ ok: true });
    expect(drawn).toEqual([[25, undefined, ["2", "1", "3"]]]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(runtime.read(topics.grid()).hasUnfinishedWrites).toBe(false);
    // The cursor went to the row that stood below before the save moved the edited one.
    expect(runtime.read(topics.cursor())).toMatchObject({ rowId: RowId.createForEntity(orders, "2") });
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("offline");
      },
      "offline",
      0,
    ],
    ["answers with no list", () => undefined as never, "commit: expected a list of results, got nothing", 1],
  ])(
    "keeps a write, as unclear, when the data source %s, and tells the error listeners only of its mistake",
    async (_what, commit, message, errorCount) => {
      const runtime = createGridRuntime({ schema, dataSource: { ...createInMemoryDataSource([order]), commit } });
      const onError = vi.fn();
      runtime.on("error", onError);
      runtime.writeCells(orders, [{ rowKey: "1", colId: "customer", value: "Contoso" }]);
      await runtime.whenIdle();
      expect(runtime.read(topics.cell(orderId, "customer"))?.value).toBe("Contoso");
      const { state } = ListedRows.pendingCellAt(runtime.read(topics.listedRows(orders))!, orderId, "customer")!;
      expect(state).toEqual({ status: "unclear", reason: new Error(message) });
      expect(onError.mock.calls).toEqual(Array(errorCount).fill([new Error(message)]));
    },
  );

  it("says once how each write ended, and lists those that failed, without waking the list for a write that did not", async () => {
    const orderOf = (rowKey: string): RowNode => ({ ...order, rowKey });
    const commit: DataSource["commit"] = async (_path, operations) =>
      operations.map((operation) =>
        operation.kind === "set" && operation.value === "bad"
          ? { kind: "refused", reason: "not a customer" }
          : { kind: "saved" },
      );
    const runtime = createGridRuntime({
      schema,
      dataSource: { ...createInMemoryDataSource(["1", "2"].map(orderOf)), commit },
    });
    const [onSaved, onFailed, onList] = [vi.fn(), vi.fn(), vi.fn()];
    runtime.on("writeSaved", onSaved);
    runtime.on("writeFailed", onFailed);
    runtime.subscribe(topics.failedWrites(), onList);
    const write = (rowKey: string, value: string) => runtime.writeCells(orders, [{ rowKey, colId: "customer", value }]);

    write("1", "bad");
    await runtime.whenIdle();
    const listed = runtime.getSnapshot(topics.failedWrites());
    const [{ writeId }] = listed;
    expect(onFailed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: orders, writeId, failure: { status: "refused", reason: "not a customer" } }),
    );
    expect(onList).toHaveBeenCalledTimes(1);

    write("2", "Contoso");
    await runtime.whenIdle();
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: orders, saved: expect.objectContaining({ rowKey: "2" }) }),
    );
    expect(runtime.getSnapshot(topics.failedWrites())).toBe(listed);
    expect(onList).toHaveBeenCalledTimes(1);

    runtime.cancelWrite(orders, writeId);
    expect(runtime.getSnapshot(topics.failedWrites())).toEqual([]);
    expect(onFailed).toHaveBeenCalledTimes(1);
  });

  it("lets a host edit a cell by methods alone, and wakes nobody for what is typed", () => {
    const runtime = createGridRuntime({
      schema: {
        ...schema,
        levels: {
          ...schema.levels,
          orders: { columns: [{ id: "customer", edit: { startsOn: [] } }], childLevels: ["lines"] },
        },
      },
      dataSource: createInMemoryDataSource([order]),
    });
    const [onCell, onGrid] = [vi.fn(), vi.fn()];
    runtime.subscribe(topics.cell(orderId, "customer"), onCell);
    runtime.subscribe(topics.grid(), onGrid);
    const cell = () => runtime.getSnapshot(topics.cell(orderId, "customer"))!;
    expect(cell().isEditable).toBe(true);

    expect(runtime.openEdit({ kind: "enter" }, { rowId: orderId, colId: "customer" })).toEqual({ ok: true });
    const { editId } = cell().edit!;
    expect(runtime.getSnapshot(topics.grid()).hasUnfinishedWrites).toBe(true);
    expect([onCell, onGrid].map((listener) => listener.mock.calls.length)).toEqual([1, 1]);

    expect(runtime.reportEditValue(editId, { kind: "unparsed" })).toEqual({ ok: true });
    expect(runtime.commitEdit(editId)).toEqual({ ok: false, refusal: { why: "editUnparsed" } });
    runtime.reportEditValue(editId, { kind: "value", value: "Contoso" });
    expect([onCell, onGrid].map((listener) => listener.mock.calls.length)).toEqual([1, 1]);

    expect(runtime.commitEdit(editId)).toEqual({ ok: true });
    expect(cell()).toMatchObject({ value: "Contoso", edit: null });
    expect(runtime.getSnapshot(topics.grid()).hasUnfinishedWrites).toBe(false);
    expect(runtime.cancelEdit(editId)).toEqual({ ok: false, refusal: { why: "staleEdit" } });
  });

  it("writes only where the data source can save", () => {
    const source = createInMemoryDataSource([order]);
    const { commit: _, ...withoutCommit } = source;
    const cells = [{ rowKey: "1", colId: "customer", value: "Contoso" }];
    for (const dataSource of [{ ...source, levelAbilities: { orders: { canWrite: false } } }, withoutCommit]) {
      const runtime = createGridRuntime({ schema, dataSource });
      expect(runtime.writeCells(orders, cells)).toEqual({ ok: false, refusal: { why: "notWritable" } });
      expect(runtime.read(topics.cell(orderId, "customer"))?.value).toBe("Northwind");
    }
  });

  it("can be shared by two grids, and outlives either", () => {
    const source = createInMemoryDataSource([order]);
    const [first, second] = [0, 1].map(() =>
      createGridRuntime({ schema, dataSource: source, areDetailsExpandedByDefault: true }),
    );
    first.dispose();
    source.replaceRows([]);
    expect(second.read(topics.level(orders))?.rowCount).toBe(0);
  });
});

describe("a save of a line that changes its order's total", () => {
  const pricedSchema = {
    rootLevelName: "orders",
    levels: {
      orders: { columns: [{ id: "total" }], childLevels: ["lines"] },
      lines: { columns: [{ id: "price" }], childLevels: [] },
    },
  };

  /**
   * Saves a line's price as 12, where it and the order's total were 10, over a
   * server that adds up the total. Gives the total then shown, and what was
   * fetched since the save.
   */
  async function savePrice({
    isTotalAnswered = false,
    isOrderReported = false,
    isEverySaveRefetched = false,
  }): Promise<{ readonly total: unknown; readonly fetched: readonly LevelPath[] }> {
    let price = 10;
    let notify = (_change: OutsideRowsChange) => {};
    const fetched: LevelPath[] = [];
    const runtime = createGridRuntime({
      schema: pricedSchema,
      areDetailsExpandedByDefault: true,
      dataSource: {
        async fetch({ path }) {
          fetched.push(path);
          return {
            nodes: [
              path === orders
                ? { rowKey: "1", levelName: "orders", values: { total: price } }
                : { rowKey: "a", levelName: "lines", values: { price } },
            ],
          };
        },
        subscribeRowsChanged(listener) {
          notify = listener;
          return () => {};
        },
        async commit(_path, operations) {
          price = 12;
          if (isOrderReported) notify({ path: orders });
          return operations.map(() => ({
            kind: "saved",
            value: isTotalAnswered ? { masterValues: { total: price } } : undefined,
          }));
        },
      },
    });
    if (isEverySaveRefetched) runtime.on("writeSaved", ({ path }) => runtime.refetchWhenShown(path));
    await runtime.whenIdle();
    expect(fetched).toEqual([orders, lines]);
    fetched.length = 0;

    expect(runtime.writeCells(lines, [{ rowKey: "a", colId: "price", value: 12 }])).toEqual({ ok: true });
    await runtime.whenIdle();
    expect(runtime.read(topics.cell(RowId.createForEntity(lines, "a"), "price"))).toMatchObject({ value: 12 });
    const total = runtime.read(topics.cell(orderId, "total"))?.value;
    runtime.dispose();
    return { total, fetched };
  }

  it("shows the total with no fetch when the save's answer has it", async () => {
    expect(await savePrice({ isTotalAnswered: true })).toEqual({ total: 12, fetched: [] });
  });

  it("shows the total after one fetch of the orders when the data source reports them", async () => {
    expect(await savePrice({ isOrderReported: true })).toEqual({ total: 12, fetched: [orders] });
  });

  it("leaves the total as it was, and fetches nothing, when the data source says nothing of it", async () => {
    expect(await savePrice({})).toEqual({ total: 10, fetched: [] });
  });

  it("fetches the lines once when the host asks for that after every save", async () => {
    expect(await savePrice({ isEverySaveRefetched: true })).toEqual({ total: 10, fetched: [lines] });
  });
});

describe("a grid over a source that answers later", () => {
  it("loads level by level, and tells those who listen as each answer comes", async () => {
    const { dataSource, requests } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: true });
    const statuses: unknown[] = [];
    const root = topics.level(orders);
    runtime.subscribe(root, () => statuses.push(runtime.getSnapshot(root)?.status));
    expect(runtime.getSnapshot(root)?.status).toBe("initialLoading");

    requests[0].resolve({ nodes: [order] });
    await settled();
    expect(statuses).toEqual(["ready"]);
    expect(requests.map(({ path }) => path)).toEqual([orders, lines]);

    const [detail] = runtime.read(topics.row(orderId))!.detailPaths;
    expect(runtime.read(topics.level(detail))?.status).toBe("initialLoading");
    requests[1].resolve({ nodes: [line] });
    await settled();
    expect(runtime.read(topics.level(detail))).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("aborts a fetch that is replaced, and shows the later answer whichever comes last", async () => {
    const { dataSource, requests } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: false });
    runtime.dispatch({ do: "refetchImmediate", path: orders });
    expect(requests.map(({ signal }) => signal.aborted)).toEqual([true, false]);

    requests[1].resolve({ nodes: [order] });
    await settled();
    requests[0].resolve({ nodes: [] });
    await settled();
    expect(runtime.read(topics.level(orders))?.rowCount).toBe(1);
  });

  it("shows rows that change faster than they can be fetched, one fetch after another", async () => {
    const { dataSource, requests, changed } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: false });
    const root = topics.level(orders);
    for (let count = 1; count <= 3; count++) {
      changed(orders);
      changed(orders);
      expect(requests).toHaveLength(count);
      requests[count - 1].resolve({
        nodes: Array.from({ length: count }, (_, key) => ({ ...order, rowKey: `${key}` })),
      });
      await settled();
      expect(runtime.read(root)).toMatchObject({ status: "refreshing", rowCount: count });
    }
    expect(requests.some(({ signal }) => signal.aborted)).toBe(false);

    requests[3].resolve({ nodes: [order] });
    await settled();
    expect(runtime.read(root)).toMatchObject({ status: "ready", rowCount: 1 });
    expect(requests).toHaveLength(4);
  });

  it("lets a fetch finish when its row collapses, and lets go of everything when it is disposed", async () => {
    const { dataSource, requests, isListening } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: true });
    requests[0].resolve({ nodes: [order] });
    await settled();
    runtime.dispatch({ do: "setDetailsExpanded", rowId: orderId, isExpanded: false });
    expect(requests[1].signal.aborted).toBe(false);

    runtime.dispatch({ do: "refetchWhenShown", path: orders });
    runtime.dispose();
    expect(requests.slice(1).map(({ signal }) => signal.aborted)).toEqual([true, true]);
    expect(isListening()).toBe(false);
  });
});

describe("a source that fails", () => {
  const fails = (how: string): DataSource => ({
    fetch() {
      if (how === "fetch throws") throw new Error(how);
      if (how === "fetch rejects") return Promise.reject(new Error(how));
      return undefined as never;
    },
  });

  it.each(["fetch throws", "fetch rejects", "no answer"])(
    "does not throw into the host when %s: the level shows it and the host is told once",
    async (how) => {
      const runtime = createGridRuntime({ schema, dataSource: fails(how), areDetailsExpandedByDefault: true });
      await settled();
      const view = runtime.read(topics.level(orders))!;
      expect(view.status).toBe("initialError");
      if (how !== "no answer") expect(view.error?.message).toBe(how);
      expect(reportError).toHaveBeenCalledExactlyOnceWith(view.error);
      expect(() => runtime.dispose()).not.toThrow();
    },
  );

  it("loads when it is fetched again after the data source could not fetch the level", () => {
    const source = createInMemoryDataSource([order]);
    let isDown = true;
    const fetch = vi.fn<DataSource["fetch"]>((request, signal) => {
      if (isDown) throw new Error("down");
      return source.fetch(request, signal);
    });
    const runtime = createGridRuntime({ schema, dataSource: { fetch }, areDetailsExpandedByDefault: false });
    const retry = () => runtime.dispatch({ do: "refetchWhenShown", path: orders });

    retry();
    expect(runtime.read(topics.level(orders))?.status).toBe("initialError");
    expect(fetch).toHaveBeenCalledTimes(2);

    isDown = false;
    retry();
    expect(runtime.read(topics.level(orders))).toMatchObject({ status: "ready", rowCount: 1, error: undefined });
  });

  it("shows its rows, and tells the host, when it cannot be listened to", () => {
    const error = new Error("no socket");
    const dataSource: DataSource = {
      ...createInMemoryDataSource([order]),
      subscribeRowsChanged() {
        throw error;
      },
    };
    const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: true });
    expect(runtime.read(topics.level(orders))?.status).toBe("ready");
    expect(reportError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("stops the grid, and what it had running, when reading a row throws", async () => {
    const bug = new Error("a getter");
    const trap = {
      get rowKey(): string {
        throw bug;
      },
    };
    const { dataSource, requests, isListening } = createRemoteDataSource();
    const runtime = createGridRuntime({ schema, dataSource, areDetailsExpandedByDefault: true });
    requests[0].resolve({ nodes: [trap as RowNode] });
    await settled();
    expect(runtime.read(topics.grid()).life).toBe("faulted");
    expect(reportError).toHaveBeenCalledExactlyOnceWith(bug);
    expect(isListening()).toBe(false);
  });
});

describe("orders typed one after another at the end of a paged list", () => {
  const ordersSchema = {
    rootLevelName: "orders",
    levels: {
      orders: {
        columns: [{ id: "total", edit: { startsOn: ["enter"] } }],
        childLevels: [],
        options: { canCreateDrafts: true },
      },
    },
  } as const;
  const priced = (rowKey: string, total: number): RowNode => ({ rowKey, levelName: "orders", values: { total } });

  it("are all saved and change no old order when they fill the page, and the blank row goes once the cursor has left it", () => {
    const source = createInMemoryDataSource([priced("1", 10), priced("2", 20)]);
    const runtime = createGridRuntime({
      schema: ordersSchema,
      dataSource: {
        ...source,
        fetch: ({ path, query, page }) => cutPage(source.fetch({ path, query }).nodes, page, 3),
      },
    });
    const listed = () => {
      const rows = runtime.read(topics.listedRows(orders))!;
      return ListedRows.between(rows, 0, ListedRows.count(rows));
    };
    /** Types `total` in the cell the cursor is on and presses Enter. */
    function typeAndEnter(total: number): void {
      const location = runtime.read(topics.cursor());
      if (location.at !== "cell") throw new Error("the cursor is on no cell");
      runtime.openEdit({ kind: "enter" });
      runtime.commitEdit(runtime.read(topics.cell(location.rowId, "total"))!.edit!.editId, total, "down");
    }

    runtime.dispatch({ do: "moveCursor", to: { rowId: listed().at(-1)!.id, colId: "total" } });
    for (const total of [30, 40, 50, 60]) typeAndEnter(total);
    const { nodes } = source.fetch({ path: orders });
    const saved = NodeTable.is(nodes) ? Array.from({ length: 6 }, (_, at) => NodeTable.at(nodes, at)) : nodes;
    expect((saved as readonly RowNode[]).map(({ values }) => values.total)).toEqual([10, 20, 30, 40, 50, 60]);
    expect(runtime.read(topics.level(orders))).toMatchObject({ page: { number: 1, isLast: false } });
    expect(listed().at(-1)!.kind).toBe("draft");

    runtime.dispatch({ do: "moveCursor", to: { rowId: RowId.createForEntity(orders, "1"), colId: "total" } });
    expect(listed().at(-1)!.kind).toBe("draft");
    runtime.refetchWhenShown(orders);
    expect(listed().map(({ values }) => values.total)).toEqual([10, 20, 30]);
  });
});

describe("setQuery and setPage of a running grid", () => {
  it("ask the data source from the initial query and page on, and say when the rows are in, or that nothing had to be fetched", async () => {
    const asked: unknown[] = [];
    let isServerUp = true;
    const runtime = createGridRuntime({
      schema,
      dataSource: {
        fetch({ query, page }) {
          asked.push([query, page.number]);
          if (!isServerUp) throw new Error("server is down");
          return { nodes: [order], page: { number: page.number, isLast: false } };
        },
      },
      initialQueries: { orders: { region: "north" } },
      initialPages: { orders: { number: 3 } },
    });
    runtime.on("error", () => {});
    expect(runtime.read(topics.level(orders))).toMatchObject({ query: { region: "north" }, page: { number: 3 } });

    const southern = runtime.setQuery(orders, { region: "south" });
    expect(await southern).toEqual({ ok: true, outcome: "ready" });
    expect(await runtime.setQuery(orders, { region: "south" })).toEqual({ ok: true, outcome: "unchanged" });
    expect(await runtime.setPage(orders, { number: 2 })).toEqual({ ok: true, outcome: "ready" });
    expect(await runtime.setPage(orders, { number: 2 })).toEqual({ ok: true, outcome: "unchanged" });
    expect(await runtime.setPage(orders, { number: 0 })).toEqual({ ok: false, refusal: { why: "noSuchPage" } });
    isServerUp = false;
    expect(await runtime.setPage(orders, { number: 4 })).toEqual({ ok: true, outcome: "error" });

    const [north, south] = [{ region: "north" }, { region: "south" }];
    expect(asked).toEqual([
      [north, 3],
      [south, 1],
      [south, 2],
      [south, 4],
    ]);
  });
});

describe("the action of a cell", () => {
  /** A grid with the cursor on the customer of an order, which opens the customer by `run`. */
  function startOnCustomer(run: (context: CellActivationContext) => void | Promise<void>) {
    const runtime = createGridRuntime({
      schema: {
        rootLevelName: "orders",
        levels: { orders: { columns: [{ id: "customer", activation: { run } }], childLevels: [] } },
      },
      dataSource: createInMemoryDataSource([order]),
    });
    const onError = vi.fn();
    runtime.on("error", onError);
    runtime.dispatch({ do: "moveCursor", to: { rowId: orderId, colId: "customer" } });
    return { runtime, onError, pressEnter: () => runtime.dispatch(keyCommand("Enter")) };
  }

  it("is given the cell's value, row and path, and has been called when the key's dispatch returns", () => {
    const run = vi.fn();
    const { pressEnter } = startOnCustomer(run);
    expect(pressEnter()).toEqual({ ok: true, isConsumed: true });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]).toMatchObject([
      { value: "Northwind", row: { id: orderId, kind: "record" }, path: orders },
    ]);
  });

  it.each([
    [
      "throws",
      (error: Error) => {
        throw error;
      },
    ],
    ["rejects", (error: Error) => Promise.reject(error)],
  ])("that %s reaches the error listeners, and the grid goes on", async (_how, fail) => {
    const error = new Error("no such page");
    const run = vi.fn(() => fail(error));
    const { runtime, onError, pressEnter } = startOnCustomer(run);
    pressEnter();
    await settled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);

    expect(runtime.read(topics.grid()).life).toBe("live");
    pressEnter();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
