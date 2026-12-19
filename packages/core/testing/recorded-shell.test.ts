import { describe, expect, it } from "vitest";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import { LevelPath, RowId, type RowNode } from "../src/core/shared";
import { topics } from "../src/selectors";
import { createRecordedShell, shellMatches, type RecordedShellOptions } from "./recorded-shell";
import { brokenRules } from "./valid";

const structure: GridStructure = {
  rootLevel: "customers",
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
const rowA = RowId.createEntityRowId(LevelPath.root("customers"), "A");

/** Outside work that is done at once: customer A has an order, and the orders level is level 2. */
const answeringAtOnce: EffectRunners = {
  outsideChanges: () => () => {},
  dataSourceLevel(_effect, emit) {
    emit({ kind: "dataSourceLevelReceived" });
    return () => {};
  },
  fetch({ levelId }, emit) {
    emit({ kind: "rowsFetched", nodes: levelId === 1 ? [customer("A", [order("7")])] : [order("7")] });
    return () => {};
  },
};

function start(effectRunners: EffectRunners) {
  const recorded = createRecordedShell({ structure, defaultDetailsExpanded: "none", effectRunners });
  const levelId = recorded.shell.read(topics.grid()).rootLevelId;
  const setExpanded = (expanded: boolean) => recorded.shell.dispatch({ do: "setDetailsExpanded", levelId, rowId: rowA, expanded });
  /** What must hold at rest: the state is valid and the shell runs what it lists. */
  const problems = () => [...brokenRules(recorded.state()), ...shellMatches(recorded.state(), recorded.running())];
  return { ...recorded, setExpanded, problems };
}

describe("a recorded shell", () => {
  it("runs what the state lists after load, expand, collapse and dispose", () => {
    const { shell, state, running, setExpanded, problems } = start(answeringAtOnce);
    expect(problems()).toEqual([]);
    expect(OpenLevels.ids(state().openLevels)).toEqual([1]);

    setExpanded(true);
    expect(OpenLevels.ids(state().openLevels)).toEqual([1, 2]);
    expect(problems()).toEqual([]);

    setExpanded(false);
    expect(OpenLevels.ids(state().openLevels)).toEqual([1]);
    expect(problems()).toEqual([]);

    shell.dispose();
    expect(state().life).toBe("disposed");
    expect(problems()).toEqual([]);
  });

  it("holds the tickets of effects that wait, until the level closes and they are cancelled", () => {
    const waiting: EffectRunners = {
      ...answeringAtOnce,
      fetch: ({ levelId }, emit) => {
        if (levelId === 1) emit({ kind: "rowsFetched", nodes: [customer("A", [order("7")])] });
        return () => {};
      },
    };
    const { running, state, setExpanded, problems } = start(waiting);
    setExpanded(true);
    const fetchOfOrders = [...running()].find((ticket) => ticket.startsWith("fetch:"));
    expect(fetchOfOrders).toBeDefined();
    expect(problems()).toEqual([]);

    setExpanded(false);
    expect(running().has(fetchOfOrders!)).toBe(false);
    expect(state().effects.has(fetchOfOrders!)).toBe(false);
    expect(problems()).toEqual([]);
  });
});

describe("shellMatches", () => {
  const { state, running, shell } = start(answeringAtOnce);
  const live = state();
  const [ticket] = [...running()];

  it("says which effect is listed and not running, and which is running and not listed", () => {
    expect(shellMatches(live, new Set())).toContain(`Effect ${ticket} is listed but not running.`);
    expect(shellMatches(live, new Set([...running(), "fetch:99"]))).toEqual(["Effect fetch:99 is running but not listed."]);
  });

  it("says an effect is running that a disposed state no longer lists", () => {
    shell.dispose();
    expect(shellMatches(state(), new Set([ticket]))).toEqual([`Effect ${ticket} is running but not listed.`]);
  });
});
