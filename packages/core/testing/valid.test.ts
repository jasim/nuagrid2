import { describe, expect, it } from "vitest";
import { DataSync } from "../src/core/data-sync";
import { NO_EFFECTS } from "../src/core/effects";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels, type GridStructure } from "../src/core/open-levels";
import { LevelPath, RowId, type RowNode } from "../src/core/shared";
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
const rowA = RowId.createEntityRowId(customers, "A");
const start = createSession(structure, "none", createModelSource([customer("A", [order("7")]), customer("B", [])]));
const ROOT = OpenLevels.rootId(start.state.openLevels);
const setExpanded = (expanded: boolean): SessionStep => ({
  kind: "command",
  command: { do: "setDetailsExpanded", levelId: ROOT, rowId: rowA, expanded },
});
const rootLoaded = foldSession(start, [{ kind: "answer" }, { kind: "answer" }]);
const expanded = foldSession(rootLoaded, [setExpanded(true), { kind: "answer" }]);
const ORDERS = OpenLevels.at(expanded.state.openLevels, LevelPath.child(customers, "A", "orders"))!.id;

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
    expect(brokenRules({ ...expanded.state, rowsByLevel: rowsByLevel.set(99, rowsByLevel.get(ROOT)!) })).toContain(
      "Level 99 has listed rows but is not open.",
    );
  });

  it("says a level whose data source level is received has no load in data sync", () => {
    expect(brokenRules({ ...rootLoaded.state, sync: DataSync.NO_SYNC })).toContain(
      `Level ${ROOT} has its data source level but no load in data sync.`,
    );
  });

  it("says a level is under a row that its parent does not list", () => {
    const emptied = expanded.state.rowsByLevel.set(ROOT, ListedRows.create(customers));
    expect(brokenRules({ ...expanded.state, rowsByLevel: emptied })).toContain(
      `Level ${ORDERS} is under row "A", which level ${ROOT} does not list.`,
    );
  });

  it("says a fetch is out for a level that is not open", () => {
    const effects = expanded.state.effects.set("fetch:99", { kind: "fetch", levelId: 99, stamp: 99 });
    expect(brokenRules({ ...expanded.state, effects })).toContain("A fetch is out for level 99, whose data source level is not open.");
  });

  it("says the cursor is not at none", () => {
    expect(brokenRules({ ...rootLoaded.state, cursor: { at: "row", levelId: ROOT, rowId: rowA } })).toEqual(["The cursor is not at none."]);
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
