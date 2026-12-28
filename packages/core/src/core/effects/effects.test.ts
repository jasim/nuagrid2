import { expect, it } from "vitest";
import { OpenLevels, type GridStructure } from "../open-levels";
import { LevelPath, RowId, type Query, type RowNode } from "../shared";
import { createGridState, transition, type GridCommand, type GridState } from "../transition";
import { hasRequestOut, NO_EFFECTS, type GridEffect } from "./effects";

it("finds a request among many without looking through them all", () => {
  let lookedAtEffectCount = 0;
  const counted = <Effect extends GridEffect>(effect: Effect): Effect =>
    new Proxy(effect, {
      get(target, field, receiver) {
        if (field === "kind") lookedAtEffectCount++;
        return Reflect.get(target, field, receiver);
      },
    });
  const listening = NO_EFFECTS.set("outsideChanges", counted({ kind: "outsideChanges" }));
  expect(hasRequestOut(listening)).toBe(false);

  const path = LevelPath.root("orders");
  let effects = listening;
  for (let stamp = 1; stamp <= 1_000; stamp++)
    effects = effects.set(`fetch:${stamp}`, counted({ kind: "fetch", path, stamp, query: {}, page: { number: 1 } }));
  lookedAtEffectCount = 0;
  expect(hasRequestOut(effects)).toBe(true);
  expect(lookedAtEffectCount).toBeLessThanOrEqual(2);
});

it("fetches a level with its query and page, also after its row was collapsed and expanded", () => {
  const structure: GridStructure = {
    rootLevelName: "orders",
    levels: { orders: { columns: [], childLevels: ["lines"] }, lines: { columns: [], childLevels: [] } },
  };
  const orders = LevelPath.root("orders");
  const lines = LevelPath.child(orders, "5", "lines");
  const order5: RowNode = { rowKey: "5", levelName: "orders", values: {} };
  const bySku: Query = { sort: [{ colId: "sku", direction: "ascending" }] };

  const fetchesOut = (state: GridState) => {
    const fetches: Extract<GridEffect, { kind: "fetch" }>[] = [];
    state.effects.forEach((effect) => void (effect.kind === "fetch" && fetches.push(effect)));
    return fetches;
  };
  const answerFetch = (state: GridState, nodes: readonly RowNode[]) => {
    const ticket = `fetch:${fetchesOut(state)[0]!.stamp}`;
    return transition(state, { kind: "result", ticket, result: { kind: "rowsFetched", nodes } }).state;
  };
  const run = (state: GridState, command: GridCommand) => transition(state, { kind: "command", command }).state;
  const setExpanded = (isExpanded: boolean): GridCommand => ({
    do: "setDetailsExpanded",
    rowId: RowId.createForEntity(orders, "5"),
    isExpanded,
  });

  const created = createGridState(structure, false, { writableLevelNames: [] });
  expect(fetchesOut(created)).toMatchObject([{ path: orders, query: {}, page: { number: 1 } }]);

  const expanded = run(answerFetch(created, [order5]), setExpanded(true));
  expect(fetchesOut(expanded)).toMatchObject([{ path: lines, query: {}, page: { number: 1 } }]);

  const loaded = answerFetch(expanded, []);
  const sorted = OpenLevels.setQuery(loaded.openLevels, lines, bySku);
  const onPage2 = { ...loaded, openLevels: OpenLevels.setPage(sorted, lines, { number: 2 }) };
  // The lines change while they are hidden, so they are fetched again once they are shown.
  const hidden = run(run(onPage2, setExpanded(false)), { do: "refetchWhenShown", path: lines });
  expect(fetchesOut(hidden)).toEqual([]);
  expect(fetchesOut(run(hidden, setExpanded(true)))).toMatchObject([
    { path: lines, query: bySku, page: { number: 2 } },
  ]);
});
