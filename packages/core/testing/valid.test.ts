import { describe, expect, it } from "vitest";
import { Cursor, type CursorLocation } from "../src/core/cursor";
import { DataSync } from "../src/core/data-sync";
import { NO_EFFECTS } from "../src/core/effects";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import { Expansion, LevelPath, RowId, type RowNode } from "../src/core/shared";
import { createModelSource } from "./model-source";
import { advanceSession, createSession, foldSession, type SessionStep } from "./session";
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

const customers = LevelPath.root("customers");
const rowA = RowId.createForEntity(customers, "A");
const start = createSession(structure, false, createModelSource([customer("A", [order("7")]), customer("B", [])]));
const ROOT = customers;
const setExpanded = (expanded: boolean): SessionStep => ({
  kind: "command",
  command: { do: "setDetailsExpanded", rowId: rowA, expanded },
});
const rootLoaded = foldSession(start, [{ kind: "answer" }, { kind: "answer" }]);
const expanded = foldSession(rootLoaded, [setExpanded(true), { kind: "answer" }]);
const ORDERS = LevelPath.child(customers, "A", "orders");
const NOT_OPEN = LevelPath.child(customers, "B", "orders");

describe("brokenRules over a session of customers with orders", () => {
  it("is empty after each step, from the first state to dispose", () => {
    const steps: SessionStep[] = [
      { kind: "answer" }, // The root's level.
      { kind: "answer" }, // The root's rows.
      setExpanded(true),
      { kind: "answer" }, // The orders' level.
      { kind: "answer", fails: true }, // The orders fail to load.
      setExpanded(false),
      { kind: "command", command: { do: "dispose" } },
    ];
    let session = start;
    expect(brokenRules(session.state)).toEqual([]);
    for (const step of steps) {
      session = advanceSession(session, step);
      expect(brokenRules(session.state), JSON.stringify(step)).toEqual([]);
    }
    expect(session.state.life).toBe("disposed");
  });
});

describe("brokenRules over a state that was broken by hand", () => {
  it("says a level has no listed rows, or that listed rows have no level", () => {
    const { rowsByLevel } = expanded.state;
    // The root's, while the orders are open under one of its rows.
    expect(brokenRules({ ...expanded.state, rowsByLevel: rowsByLevel.delete(ROOT) })).toContain(
      `Level ${ROOT} is open but has no listed rows.`,
    );
    expect(brokenRules({ ...expanded.state, rowsByLevel: rowsByLevel.set(NOT_OPEN, rowsByLevel.get(ROOT)!) })).toContain(
      `Level ${NOT_OPEN} has listed rows but is not open.`,
    );
  });

  it("says an open level has no load in data sync", () => {
    expect(brokenRules({ ...rootLoaded.state, sync: DataSync.NO_SYNC })).toContain(
      `Level ${ROOT} is open but has no load in data sync.`,
    );
  });

  it("says a level is under a row that its parent does not list", () => {
    const emptied = expanded.state.rowsByLevel.set(ROOT, ListedRows.create(customers));
    expect(brokenRules({ ...expanded.state, rowsByLevel: emptied })).toContain(
      `Level ${ORDERS} is under row "A", which the level above does not list.`,
    );
  });

  it("says a fetch is out for a level that is not open", () => {
    const effects = expanded.state.effects.set("fetch:99", { kind: "fetch", path: NOT_OPEN, stamp: 99 });
    expect(brokenRules({ ...expanded.state, effects })).toContain(`A fetch is out for level ${NOT_OPEN}, which is not open.`);
  });

  it("says a hidden level has a fetch out that no promise waits on, and a shown one owes a fetch", () => {
    // The orders are loading; collapsing their row by hand leaves the fetch out.
    const loading = foldSession(rootLoaded, [setExpanded(true)]).state;
    const collapsed = Expansion.withExpanded(loading.detailsExpansion, rowA, false);
    expect(brokenRules({ ...loading, detailsExpansion: collapsed })).toContain(`Level ${ORDERS} is hidden but has a fetch out that no promise waits on.`);

    // Collapsed as it should be, the orders owe their fetch; expanding by hand leaves it owed.
    const hidden = advanceSession(foldSession(rootLoaded, [setExpanded(true)]), setExpanded(false)).state;
    expect(brokenRules(hidden)).toEqual([]);
    const reopened = Expansion.withExpanded(hidden.detailsExpansion, rowA, true);
    expect(brokenRules({ ...hidden, detailsExpansion: reopened })).toContain(`Level ${ORDERS} is shown but owes a fetch.`);
  });

  it("says a shown row that is expanded has no levels open under it", () => {
    const detailsExpansion = Expansion.withExpanded(rootLoaded.state.detailsExpansion, rowA, true);
    expect(brokenRules({ ...rootLoaded.state, detailsExpansion })).toContain(
      `Row "A" of shown level ${ROOT} is expanded but has no levels open under it.`,
    );
  });

  it("says the cursor is on a row that is not listed, is hidden, cannot hold it there, or in a column its level does not have", () => {
    const placement = { focus: "keep", scroll: "keep" } as const;
    const at = (state: typeof rootLoaded.state, to: CursorLocation) => ({ ...state, cursor: Cursor.moveTo(state.cursor, to, placement)[0] });
    const lineOf7 = RowId.createForEntity(ORDERS, "7");
    const total = RowId.create(customers, "summary", "total");
    const withTotal = foldSession(createSession(structure, false, createModelSource([customer("A", []), { rowKey: "total", levelName: "customers", values: {}, kind: "summary" }])), [
      { kind: "answer" },
      { kind: "answer" },
    ]).state;
    const disposed = advanceSession(rootLoaded, { kind: "command", command: { do: "dispose" } }).state;
    const collapsed = advanceSession(expanded, setExpanded(false)).state;
    expect(brokenRules(at(expanded.state, { at: "cell", rowId: lineOf7, colId: "total" }))).toEqual([]);
    expect(brokenRules(at(disposed, { at: "row", rowId: rowA }))).toEqual([`The cursor is on row "A" of level ${ROOT}, which it does not list.`]);
    expect(brokenRules(at(collapsed, { at: "cell", rowId: lineOf7, colId: "total" }))).toEqual([
      `The cursor is on row "7" of level ${ORDERS}, which is hidden.`,
    ]);
    expect(brokenRules(at(withTotal, { at: "row", rowId: total }))).toEqual([
      `The cursor is on row "total" of level ${ROOT}, whose kind does not hold it there.`,
    ]);
    expect(brokenRules(at(rootLoaded.state, { at: "cell", rowId: rowA, colId: "total" }))).toEqual([
      `The cursor is on row "A" of level ${ROOT}, in column "total", which the level does not have.`,
    ]);
  });

  it("says when effects is not what allEffects gives, and that a disposed state lists none", () => {
    const [ticket] = [...effectTickets(expanded.state.effects)];
    expect(brokenRules({ ...expanded.state, effects: NO_EFFECTS })).toContain(`Effect ${ticket} is called for but not listed.`);
    const disposed = advanceSession(expanded, { kind: "command", command: { do: "dispose" } }).state;
    expect(brokenRules({ ...disposed, effects: expanded.state.effects })).toContain(`Effect ${ticket} is listed but nothing calls for it.`);
  });
});

function effectTickets(effects: typeof NO_EFFECTS): string[] {
  const tickets: string[] = [];
  effects.forEach((_effect, ticket) => tickets.push(ticket));
  return tickets;
}
