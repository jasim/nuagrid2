import { describe, expect, it } from "vitest";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import { LevelPath, RowId, type RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createRecordedShell, shellMismatches, type RecordedShellOptions } from "./recorded-shell";
import { brokenRules } from "./valid";

const structure: GridStructure = {
  rootLevelName: "customers",
  levels: {
    customers: { columns: [{ id: "name" }], childLevels: ["orders"] },
    orders: { columns: [{ id: "total" }], childLevels: [] },
  },
};
const order = (rowKey: string): RowNode => ({ rowKey, levelName: "orders", values: { total: 10 } });
const customer = (rowKey: string, orders: readonly RowNode[]): RowNode => ({
  rowKey,
  levelName: "customers",
  values: { name: rowKey },
  childLevels: { orders },
});
type EffectRunners = RecordedShellOptions["effectRunners"];
const customers = LevelPath.root("customers");
const ordersOfA = LevelPath.child(customers, "A", "orders");
const rowA = RowId.createForEntity(customers, "A");

/** Outside work that is done at once: customer A has an order. */
const answeringAtOnce: EffectRunners = {
  outsideChanges: () => () => {},
  fetch({ path }, emit) {
    emit({ kind: "rowsFetched", nodes: path === customers ? [customer("A", [order("7")])] : [order("7")] });
    return () => {};
  },
  commit: () => () => {},
};

function start(effectRunners: EffectRunners) {
  const recorded = createRecordedShell({ structure, areDetailsExpandedByDefault: false, effectRunners });
  const setExpanded = (isExpanded: boolean) =>
    recorded.shell.dispatch({ do: "setDetailsExpanded", rowId: rowA, isExpanded });
  /** What must hold at rest: the state is valid and the shell runs what it lists. */
  const problems = () => [...brokenRules(recorded.state()), ...shellMismatches(recorded.state(), recorded.running())];
  return { ...recorded, setExpanded, problems };
}

describe("a recorded shell", () => {
  it("runs what the state lists after load, expand, collapse and dispose", () => {
    const { shell, state, running, setExpanded, problems } = start(answeringAtOnce);
    expect(problems()).toEqual([]);
    expect(OpenLevels.paths(state().openLevels)).toEqual([customers]);

    setExpanded(true);
    expect([...OpenLevels.paths(state().openLevels)].sort()).toEqual([customers, ordersOfA].sort());
    expect(problems()).toEqual([]);

    setExpanded(false);
    // Hidden, not closed: the orders stay.
    expect([...OpenLevels.paths(state().openLevels)].sort()).toEqual([customers, ordersOfA].sort());
    expect(problems()).toEqual([]);

    shell.dispose();
    expect(state().life).toBe("disposed");
    expect(problems()).toEqual([]);
  });

  it("holds the tickets of effects that wait, until they are cancelled", () => {
    const waiting: EffectRunners = {
      ...answeringAtOnce,
      fetch: ({ path }, emit) => {
        if (path === customers) emit({ kind: "rowsFetched", nodes: [customer("A", [order("7")])] });
        return () => {};
      },
    };
    const { shell, running, state, setExpanded, problems } = start(waiting);
    setExpanded(true);
    const fetchOfOrders = [...running()].find((ticket) => ticket.startsWith("fetch:"));
    expect(fetchOfOrders).toBeDefined();
    expect(problems()).toEqual([]);

    // Another fetch takes its place.
    void shell.refetchImmediate(ordersOfA);
    expect(running().has(fetchOfOrders!)).toBe(false);
    expect(state().effects.has(fetchOfOrders!)).toBe(false);
    expect(problems()).toEqual([]);
  });
});

describe("law 9: every method that changes the state is one command", () => {
  it("sends one for each reload method, one for a write of several cells, and one to retry or cancel a write", async () => {
    const { shell, commands } = start(answeringAtOnce);
    shell.refetchWhenShown(customers);
    await shell.refetchImmediate(customers);
    const cells = [1, 2].map((value) => ({ rowKey: "A", colId: "name", value }));
    shell.writeCells(customers, cells);
    shell.retryWrite(customers, 1);
    shell.cancelWrite(customers, 1);
    expect(commands()).toEqual([
      { do: "refetchWhenShown", path: customers },
      { do: "refetchImmediate", path: customers },
      { do: "writeCells", path: customers, cells },
      { do: "retryWrite", path: customers, writeId: 1 },
      { do: "cancelWrite", path: customers, writeId: 1 },
    ]);
  });
});

describe("shellMismatches", () => {
  const { state, running, shell } = start(answeringAtOnce);
  const live = state();
  const [ticket] = [...running()];

  it("says which effect is listed and not running, and which is running and not listed", () => {
    expect(shellMismatches(live, new Set())).toContain(`Effect ${ticket} is listed but not running.`);
    expect(shellMismatches(live, new Set([...running(), "fetch:99"]))).toEqual([
      "Effect fetch:99 is running but not listed.",
    ]);
  });

  it("says an effect is running that a disposed state no longer lists", () => {
    shell.dispose();
    expect(shellMismatches(state(), new Set([ticket]))).toEqual([`Effect ${ticket} is running but not listed.`]);
  });
});
