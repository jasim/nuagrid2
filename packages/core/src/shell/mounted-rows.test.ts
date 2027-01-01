import { describe, expect, it } from "vitest";
import { createInMemoryDataSource, type DataSource } from "../core/data-source";
import { LevelPath, RowId, type RowNode } from "../core/shared";
import { topics } from "../selectors";
import { createGridRuntime, type GridRuntimeOptions } from "./index";

// A thousand orders that start expanded, each with a line, which has a shipment. The rows are in memory, and each
// answer waits until the test lets it through, as one of a slow server does.
const schema = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [{ id: "customer" }], childLevels: ["lines"] },
    lines: { columns: [{ id: "quantity" }], childLevels: ["shipments"] },
    shipments: { columns: [{ id: "status" }], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const orderId = (index: number) => RowId.createForEntity(orders, `${index}`);
const linesOf = (index: number) => LevelPath.child(orders, `${index}`, "lines");
const lineId = (index: number) => RowId.createForEntity(linesOf(index), "a");
const shipmentsOf = (index: number) => LevelPath.child(linesOf(index), "a", "shipments");
const createOrder = (index: number): RowNode => ({
  rowKey: `${index}`,
  levelName: "orders",
  values: { customer: "Northwind" },
  childLevels: {
    lines: [
      {
        rowKey: "a",
        levelName: "lines",
        values: { quantity: 1 },
        childLevels: { shipments: [{ rowKey: "s", levelName: "shipments", values: { status: "sent" } }] },
      },
    ],
  },
});
const ORDERS = Array.from({ length: 1000 }, (_, index) => createOrder(index));
/** The whole numbers from `from` up to and not including `to`. */
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);

const settled = () => new Promise((resolve) => setTimeout(resolve));

function createSlowDataSource() {
  const source = createInMemoryDataSource(ORDERS);
  const requests: {
    readonly path: LevelPath;
    readonly signal: AbortSignal;
    readonly answer: () => void;
    readonly fail: () => void;
  }[] = [];
  const dataSource: DataSource = {
    ...source,
    fetch: (request, signal) =>
      new Promise((resolve, reject) =>
        requests.push({
          path: request.path,
          signal,
          answer: () => resolve(source.fetch(request)),
          fail: () => reject(new Error("the server is down")),
        }),
      ),
  };
  return { source, dataSource, requests };
}

/** A grid of `"reported"` whose orders have come, and nothing else. */
async function startGrid(options: Partial<GridRuntimeOptions> = {}) {
  const { source, dataSource, requests } = createSlowDataSource();
  const runtime = createGridRuntime({
    schema,
    dataSource,
    areDetailsExpandedByDefault: true,
    mountedRows: "reported",
    ...options,
  });
  requests[0].answer();
  await settled();
  let seenCount = requests.length;
  /** The newest request for `path`. */
  const requestTo = (path: LevelPath) => requests.filter((each) => each.path === path).at(-1)!;
  return {
    source,
    runtime,
    requests,
    report: (from: number, to: number, path = orders) =>
      runtime.dispatch({ do: "setMountedRows", path, rows: { from, to } }),
    /** The levels asked for since the last call. */
    askedPaths() {
      const paths = requests.slice(seenCount).map(({ path }) => path);
      seenCount = requests.length;
      return paths;
    },
    requestTo,
    async answerAll(paths: readonly LevelPath[]) {
      for (const path of paths) requestTo(path).answer();
      await settled();
    },
    level: (path: LevelPath) => runtime.read(topics.level(path)),
  };
}

describe("a grid that is told which rows are mounted", () => {
  it("fetches only the orders until some are reported, and then the lines of those", async () => {
    const { runtime, requests, report, askedPaths } = await startGrid();
    expect(runtime.mountedRows).toBe("reported");
    expect(requests.map(({ path }) => path)).toEqual([orders]);

    expect(report(0, 10)).toEqual({ ok: true });
    // The requests of one report go out in no particular order.
    expect(askedPaths().sort()).toEqual(range(0, 10).map(linesOf));
    report(5, 12);
    expect(askedPaths()).toEqual([linesOf(10), linesOf(11)]);
  });

  it("cancels what is out for orders that went, keeps the lines that came, and asks again only for the cancelled", async () => {
    const { report, askedPaths, answerAll, requestTo, level } = await startGrid();
    report(0, 10);
    await answerAll(range(0, 4).map(linesOf));
    askedPaths();

    report(100, 110);
    expect(range(0, 10).map((index) => requestTo(linesOf(index)).signal.aborted)).toEqual(
      range(0, 10).map((index) => index >= 4),
    );
    expect(askedPaths()).toEqual(range(100, 110).map(linesOf));
    expect(level(linesOf(2))).toMatchObject({ status: "ready", rowCount: 1 });

    report(0, 10);
    expect(askedPaths()).toEqual(range(4, 10).map(linesOf));
  });

  it("changes nothing for the late answer or the late failure of a cancelled request", async () => {
    const { report, requestTo, level, answerAll } = await startGrid();
    report(0, 2);
    const late = [requestTo(linesOf(0)), requestTo(linesOf(1))];
    report(100, 102);
    report(0, 2);
    late[0].answer();
    late[1].fail();
    await settled();
    expect(level(linesOf(0))).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(level(linesOf(1))).toMatchObject({ status: "initialLoading", error: undefined });

    await answerAll([linesOf(0), linesOf(1)]);
    expect(level(linesOf(0))).toMatchObject({ status: "ready", rowCount: 1 });
    expect(level(linesOf(1))).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("goes to a line of an order that is out of view, whose lines nobody had asked for", async () => {
    const { runtime, report, answerAll, askedPaths } = await startGrid({ areDetailsExpandedByDefault: false });
    report(0, 10);
    const found = runtime.focusRow(lineId(900));
    expect(askedPaths()).toEqual([linesOf(900)]);
    // The user scrolls on meanwhile, which cancels only what is out for orders that were mounted.
    report(20, 30);
    await answerAll([linesOf(900)]);
    expect(await found).toEqual({ ok: true, outcome: "found" });
    expect(runtime.read(topics.cursor())).toMatchObject({ rowId: lineId(900) });
  });

  it("lets the request of a collapsed order finish, also when the order is scrolled past", async () => {
    const { runtime, report, requestTo, answerAll, level } = await startGrid();
    report(0, 2);
    runtime.dispatch({ do: "setDetailsExpanded", rowId: orderId(0), isExpanded: false });
    report(100, 102);
    expect(requestTo(linesOf(0)).signal.aborted).toBe(false);
    expect(requestTo(linesOf(1)).signal.aborted).toBe(true);
    await answerAll([linesOf(0)]);
    expect(level(linesOf(0))).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("lets a request that the host awaits finish", async () => {
    const { runtime, report, answerAll, requestTo } = await startGrid();
    report(0, 2);
    const awaited = runtime.refetchImmediate(linesOf(0));
    report(100, 102);
    expect(requestTo(linesOf(0)).signal.aborted).toBe(false);
    await answerAll([linesOf(0)]);
    expect(await awaited).toEqual({ ok: true, outcome: "ready" });
  });

  it("fetches lines that changed under an order that is not mounted once it is", async () => {
    const { source, report, askedPaths, answerAll } = await startGrid();
    report(0, 2);
    await answerAll([linesOf(0), linesOf(1)]);
    report(100, 102);
    askedPaths();
    source.updateRows(linesOf(0), [{ kind: "remove", rowKey: "a" }]);
    expect(askedPaths()).not.toContain(linesOf(0));
    report(0, 2);
    expect(askedPaths()).toContain(linesOf(0));
  });

  it("writes a line whose order was scrolled past, and moves the cursor to it", async () => {
    const { runtime, report, answerAll } = await startGrid();
    report(0, 2);
    await answerAll([linesOf(0)]);
    report(100, 102);
    const cells = [{ rowKey: "a", colId: "quantity", value: 5 }];
    expect(runtime.writeCells(linesOf(0), cells)).toEqual({ ok: true });
    expect(runtime.read(topics.cell(lineId(0), "quantity"))?.value).toBe(5);
    expect(runtime.dispatch({ do: "moveCursor", to: { rowId: lineId(0), colId: "quantity" } })).toEqual({ ok: true });
  });

  it("gives the orders now at the mounted positions their lines after a sort, and lets the others' requests finish", async () => {
    const { source, report, askedPaths, answerAll, requestTo } = await startGrid();
    report(0, 2);
    askedPaths();
    source.replaceRows([...ORDERS].reverse());
    await answerAll([orders]);
    expect(askedPaths()).toEqual([orders, linesOf(999), linesOf(998)]);
    expect(requestTo(linesOf(0)).signal.aborted).toBe(false);
  });

  it("asks again for lines that were cancelled when a sort brings their order back", async () => {
    const { source, report, askedPaths, answerAll } = await startGrid();
    report(998, 1000);
    report(0, 2);
    askedPaths();
    source.replaceRows([...ORDERS].reverse());
    await answerAll([orders]);
    expect(askedPaths()).toEqual([orders, linesOf(999), linesOf(998)]);
  });

  it("counts an order that comes in at a mounted position as mounted, also past the end that the list had", async () => {
    const { source, runtime, report, askedPaths, answerAll } = await startGrid();
    report(998, 1010);
    askedPaths();
    source.updateRows(orders, [{ kind: "insert", node: createOrder(1000) }]);
    await answerAll([orders]);
    expect(askedPaths()).toContain(linesOf(1000));

    // A remove moves the next order up into the range. The source then says that the orders changed.
    report(0, 2);
    askedPaths();
    void runtime.removeRows(orders, ["0"]);
    await settled();
    expect(askedPaths()).toEqual([linesOf(2), orders]);
  });

  it("opens the lines of a mounted order alone when every order is expanded", async () => {
    const { runtime, report, askedPaths } = await startGrid({ areDetailsExpandedByDefault: false });
    report(0, 3);
    runtime.dispatch({ do: "setDetailsExpanded", rowId: orderId(500), isExpanded: true });
    expect(askedPaths()).toEqual([]);
    runtime.dispatch({ do: "setAllDetailsExpanded", path: null, areExpanded: true });
    expect(askedPaths()).toEqual([linesOf(0), linesOf(1), linesOf(2)]);
  });

  it("asks the same of each list: a line's shipments follow the line's own order out of view and back", async () => {
    const { report, askedPaths, answerAll, requestTo } = await startGrid();
    report(0, 1);
    await answerAll([linesOf(0)]);
    askedPaths();
    report(0, 1, linesOf(0));
    expect(askedPaths()).toEqual([shipmentsOf(0)]);

    report(100, 101);
    expect(requestTo(shipmentsOf(0)).signal.aborted).toBe(true);
    askedPaths();
    report(0, 1);
    expect(askedPaths()).toEqual([shipmentsOf(0)]);
  });

  it("refuses a report for a level that is not open", async () => {
    const { report } = await startGrid();
    expect(report(0, 1, linesOf(3))).toEqual({ ok: false, refusal: { why: "noSuchLevel" } });
  });
});

describe("a grid that mounts every row", () => {
  it("refuses every report and fetches the lines of every expanded order", async () => {
    const { runtime, report, askedPaths, requests } = await startGrid({ mountedRows: undefined });
    expect(runtime.mountedRows).toBe("all");
    expect(requests).toHaveLength(1001);
    expect(report(0, 10)).toEqual({ ok: false, refusal: { why: "mountsAllRows" } });
    expect(report(0, 10, shipmentsOf(0))).toEqual({ ok: false, refusal: { why: "mountsAllRows" } });
    expect(askedPaths()).toEqual([]);
  });
});

describe("rows hidden by a collapsed row, in a grid that is told which rows are mounted", () => {
  it("fetches the lines of the orders that a collapse brings up, and of those that an expansion lists again", async () => {
    const tree = range(0, 8).map((index) => ({ ...createOrder(index), depth: index === 1 || index === 2 ? 1 : 0 }));
    const source = createInMemoryDataSource(tree);
    const asked: LevelPath[] = [];
    const runtime = createGridRuntime({
      schema,
      dataSource: {
        ...source,
        fetch(request) {
          asked.push(request.path);
          return source.fetch(request);
        },
      },
      areDetailsExpandedByDefault: true,
      mountedRows: "reported",
    });
    runtime.dispatch({ do: "setRowExpanded", rowId: orderId(0), isExpanded: false });
    runtime.dispatch({ do: "setMountedRows", path: orders, rows: { from: 0, to: 2 } });
    expect(asked).toEqual([orders, linesOf(0), linesOf(3)]);
    runtime.dispatch({ do: "setRowExpanded", rowId: orderId(0), isExpanded: true });
    expect(asked.slice(3)).toEqual([linesOf(1)]);
    runtime.dispatch({ do: "setMountedRows", path: orders, rows: { from: 0, to: 3 } });
    runtime.dispatch({ do: "setRowExpanded", rowId: orderId(0), isExpanded: false });
    expect(asked.slice(4)).toEqual([linesOf(2), linesOf(4)]);
  });
});
