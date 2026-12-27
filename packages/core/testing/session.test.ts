import { describe, expect, it } from "vitest";
import { select, topics } from "../src/selectors";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import { LevelPath, RowId, type RowNode } from "../src/core/shared";
import type { GridState } from "../src/core/transition";
import { createModelSource, withNodes } from "./model-source";
import { advanceSession, createSession, foldSession, type SessionStep } from "./session";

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

const customers = LevelPath.root("customers");
const rowA = RowId.createForEntity(customers, "A");
const rowB = RowId.createForEntity(customers, "B");
const source = createModelSource([customer("A", [order("7")]), customer("B", [])]);
const start = () => createSession(structure, false, source);
const ROOT = customers;

const rootView = (state: GridState) => select(state, topics.level(ROOT));
const ordersOf = (state: GridState, rowId: RowId) => select(state, topics.row(rowId))!.detailPaths[0];
const setExpanded = (isExpanded: boolean, rowId = rowA): SessionStep => ({
  kind: "command",
  command: { do: "setDetailsExpanded", rowId, isExpanded },
});
const rootLoaded = foldSession(start(), [{ kind: "answer" }]);

describe("a session over customers with orders", () => {
  it("loads the root when its rows come", () => {
    expect(rootView(start().state)).toMatchObject({ status: "initialLoading", rowCount: 0 });
    expect(rootView(rootLoaded.state)).toMatchObject({ status: "ready", rowCount: 2 });
  });

  it("opens the orders level when a customer is expanded, and loads it", () => {
    const expanded = foldSession(rootLoaded, [setExpanded(true), { kind: "answer" }]);
    expect(select(expanded.state, topics.level(ordersOf(expanded.state, rowA)))).toMatchObject({
      status: "ready",
      rowCount: 1,
    });
  });

  it("shows an error when the orders fail to load", () => {
    const failed = foldSession(rootLoaded, [setExpanded(true), { kind: "answer", isFailure: true }]);
    expect(select(failed.state, topics.level(ordersOf(failed.state, rowA)))).toMatchObject({ status: "initialError" });
  });

  it("fails a level that the source holds as failing", () => {
    const ordersPath = LevelPath.child(customers, "A", "orders");
    const failing = foldSession({ ...rootLoaded, source: withNodes(rootLoaded.source, ordersPath, "fails") }, [
      setExpanded(true),
      { kind: "answer" },
    ]);
    expect(select(failing.state, topics.level(ordersOf(failing.state, rowA)))).toMatchObject({
      status: "initialError",
    });
  });

  it("fetches the root again when its rows change, and shows the new ones", () => {
    const changed = foldSession(rootLoaded, [
      { kind: "rowsChanged", path: customers, nodes: [customer("A", []), customer("B", []), customer("C", [])] },
      { kind: "answer" },
    ]);
    expect(rootView(changed.state)).toMatchObject({ status: "ready", rowCount: 3 });
  });

  it("changes nothing when an answer comes after its level closed", () => {
    // The customers without A come, the second answer, while its orders are on their way.
    const closed = foldSession(rootLoaded, [
      setExpanded(true),
      { kind: "rowsChanged", path: customers, nodes: [customer("B", [])] },
      { kind: "answer", effectIndex: 1 },
    ]);
    const answered = advanceSession(closed, { kind: "answer" });
    // The answer did go through `transition`, which is what left the state alone.
    expect(answered.transitions).toHaveLength(closed.transitions.length + 1);
    expect(answered.transitions.at(-1)!.input).toMatchObject({ kind: "result" });
    expect(answered.state).toBe(closed.state);
    expect(answered.out).toEqual([]);
  });

  it("brings the rows as they were when the fetch was started, and then those they changed to", () => {
    const refetching = advanceSession(rootLoaded, { kind: "command", command: { do: "refetchWhenShown", path: ROOT } });
    const changed = advanceSession(refetching, { kind: "rowsChanged", path: customers, nodes: [customer("C", [])] });
    const old = advanceSession(changed, { kind: "answer" });
    expect(rootView(old.state)).toMatchObject({ rowCount: 2 });
    expect(rootView(advanceSession(old, { kind: "answer" }).state)).toMatchObject({ status: "ready", rowCount: 1 });
  });

  it("has no rows for a level under rows that the grid cannot show", () => {
    const opened = foldSession(rootLoaded, [setExpanded(true), { kind: "answer" }]);
    const ordersPath = ordersOf(opened.state, rowA);
    const garbled = foldSession(opened, [
      { kind: "rowsChanged", path: customers, nodes: "rows" as unknown as RowNode[] },
      { kind: "command", command: { do: "refetchWhenShown", path: ordersPath } },
      { kind: "answer" },
      { kind: "answer" },
      { kind: "answer" },
    ]);
    expect(select(garbled.state, topics.level(ordersPath))).toMatchObject({ status: "ready", rowCount: 0 });
  });

  it("hands the grid rows put in place as they were put, also null", () => {
    const changed = advanceSession(rootLoaded, {
      kind: "rowsChanged",
      path: customers,
      nodes: null as unknown as RowNode[],
    });
    expect(changed.out.at(-1)!.result).toEqual({ kind: "rowsFetched", nodes: null });
  });

  it("answers the effect its index picks among those that are out", () => {
    const bothOpen = foldSession(rootLoaded, [setExpanded(true), setExpanded(true, rowB)]);
    const answered = advanceSession(bothOpen, { kind: "answer", effectIndex: 1 });
    const fetchedLevels: LevelPath[] = [];
    answered.state.effects.forEach((effect) => effect.kind === "fetch" && fetchedLevels.push(effect.path));
    // The second fetch out, B's orders, is answered, and A's is left.
    expect(fetchedLevels).toEqual([ordersOf(answered.state, rowA)]);
  });

  it("freezes the rows of each open level, which deepFreeze does not reach in a map", () => {
    const expanded = foldSession(rootLoaded, [setExpanded(true), { kind: "answer" }]);
    for (const path of OpenLevels.paths(expanded.state.openLevels)) {
      expect(() => {
        (expanded.state.rowsByLevel.get(path) as unknown as Record<string, unknown>).written = true;
      }).toThrow(TypeError);
    }
  });

  it("makes a state that cannot be written to", () => {
    expect(() => {
      (rootLoaded.state.openLevels as { revision: number }).revision = 99;
    }).toThrow(TypeError);
    expect(() => {
      (rootLoaded.state as { life: string }).life = "disposed";
    }).toThrow(TypeError);
  });
});
