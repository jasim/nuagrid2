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
const start = createSession(structure, false, createModelSource([customer("A", [order("7")]), customer("B", [])]));
const ROOT = customers;
const setExpanded = (isExpanded: boolean): SessionStep => ({
  kind: "command",
  command: { do: "setDetailsExpanded", rowId: rowA, isExpanded },
});
const rootLoaded = foldSession(start, [{ kind: "answer" }, { kind: "answer" }]);
const expanded = foldSession(rootLoaded, [setExpanded(true), { kind: "answer" }]);
const ORDERS = LevelPath.child(customers, "A", "orders");
const NOT_OPEN = LevelPath.child(customers, "B", "orders");

const WHOLE_LIST = { query: {}, page: { number: 1 } };

describe("brokenRules over a row that is listed only for the cursor", () => {
  it("names it when the cursor is somewhere else", () => {
    const rows = ListedRows.replaceNodes(
      rootLoaded.state.rowsByLevel.get(ROOT)!,
      WHOLE_LIST,
      { nodes: [customer("B", [])] },
      [],
      "every",
      "A",
    );
    if (!rows.ok) throw rows.error;
    const rowsByLevel = rootLoaded.state.rowsByLevel.set(ROOT, rows.rows);
    expect(brokenRules({ ...rootLoaded.state, rowsByLevel })).toEqual([
      `Level ${ROOT} lists row "A" for the cursor, which is not on it or under it.`,
    ]);
  });
});

describe("brokenRules over a level that ends in a total", () => {
  // The user is on "C", which the last answer left out. The answer had "B" below the total, and then "B" was removed.
  const total: RowNode = { rowKey: "Total", levelName: "customers", kind: "summary", values: {} };
  const own = ListedRows.replaceNodes(
    ListedRows.create(ROOT),
    WHOLE_LIST,
    { nodes: [customer("A", []), customer("C", [])] },
    [],
    "every",
    null,
  );
  if (!own.ok) throw own.error;
  const answer = [customer("A", []), total, customer("B", [])];
  const kept = ListedRows.replaceNodes(own.rows, WHOLE_LIST, { nodes: answer }, [], "every", "C");
  if (!kept.ok) throw kept.error;
  const { rows } = ListedRows.putSaved(kept.rows, [{ kind: "remove", path: ROOT, rowKey: "B" }], "every");

  it("names the total when the row that is listed only for the cursor is below it", () => {
    const listed = ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => RowId.rowKey(id));
    expect(listed).toEqual(["A", "Total", "C"]);
    const rowsByLevel = rootLoaded.state.rowsByLevel.set(ROOT, rows);
    expect(brokenRules({ ...rootLoaded.state, rowsByLevel })).toContain(
      `Level ${ROOT} lists a row below "Total", a summary that ends it.`,
    );
  });
});

describe("brokenRules over a session of customers with orders", () => {
  it("is empty after each step, from the first state to dispose", () => {
    const steps: SessionStep[] = [
      { kind: "answer" }, // The root's level.
      { kind: "answer" }, // The root's rows.
      setExpanded(true),
      { kind: "answer" }, // The orders' level.
      { kind: "answer", isFailure: true }, // The orders fail to load.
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
    expect(
      brokenRules({ ...expanded.state, rowsByLevel: rowsByLevel.set(NOT_OPEN, rowsByLevel.get(ROOT)!) }),
    ).toContain(`Level ${NOT_OPEN} has listed rows but is not open.`);
  });

  it("says an open level has no load in data sync", () => {
    expect(brokenRules({ ...rootLoaded.state, sync: DataSync.create() })).toContain(
      `Level ${ROOT} is open but has no load in data sync.`,
    );
  });

  it("says a level is under a row that its parent does not list", () => {
    const emptied = expanded.state.rowsByLevel.set(ROOT, ListedRows.create(customers));
    expect(brokenRules({ ...expanded.state, rowsByLevel: emptied })).toContain(
      `Level ${ORDERS} is under row "A", which the level above does not have.`,
    );
  });

  it("says a fetch is out for a level that is not open", () => {
    const fetchOut = { kind: "fetch", path: NOT_OPEN, stamp: 99, query: {}, page: { number: 1 } } as const;
    const effects = expanded.state.effects.set("fetch:99", fetchOut);
    expect(brokenRules({ ...expanded.state, effects })).toContain(
      `A fetch is out for level ${NOT_OPEN}, which is not open.`,
    );
  });

  it("says a mounted level is stale and has no fetch out", () => {
    // The orders' rows change while they are hidden, so they are stale; expanding their row by hand asks for nothing.
    const hidden = foldSession(expanded, [
      setExpanded(false),
      { kind: "command", command: { do: "refetchWhenShown", path: ORDERS } },
    ]).state;
    expect(brokenRules(hidden)).toEqual([]);
    const reopened = Expansion.setRowExpanded(hidden.detailsExpansion, rowA, true);
    expect(brokenRules({ ...hidden, detailsExpansion: reopened })).toContain(
      `Level ${ORDERS} is mounted and stale but has no fetch out.`,
    );
  });

  it("says a shown row that is expanded has no levels open under it", () => {
    const detailsExpansion = Expansion.setRowExpanded(rootLoaded.state.detailsExpansion, rowA, true);
    expect(brokenRules({ ...rootLoaded.state, detailsExpansion })).toContain(
      `Row "A" of mounted level ${ROOT} is expanded but has no levels open under it.`,
    );
  });

  it("says the cursor is on a row that is not listed, is hidden, cannot hold it there, or in a column its level does not have", () => {
    const placement = { focus: "keep", scroll: "keep" } as const;
    const at = (state: typeof rootLoaded.state, to: CursorLocation) => ({
      ...state,
      cursor: Cursor.moveTo(state.cursor, to, placement).cursor,
    });
    const order7Id = RowId.createForEntity(ORDERS, "7");
    const total = RowId.create(customers, "summary", "total");
    const withTotal = foldSession(
      createSession(
        structure,
        false,
        createModelSource([
          customer("A", []),
          { rowKey: "total", levelName: "customers", values: {}, kind: "summary" },
        ]),
      ),
      [{ kind: "answer" }, { kind: "answer" }],
    ).state;
    const disposed = advanceSession(rootLoaded, { kind: "command", command: { do: "dispose" } }).state;
    const collapsed = advanceSession(expanded, setExpanded(false)).state;
    expect(brokenRules(at(expanded.state, { at: "cell", rowId: order7Id, colId: "total" }))).toEqual([]);
    expect(brokenRules(at(disposed, { at: "row", rowId: rowA }))).toEqual([
      `The cursor is on row "A" of level ${ROOT}, which it does not list.`,
    ]);
    expect(brokenRules(at(collapsed, { at: "cell", rowId: order7Id, colId: "total" }))).toEqual([
      `The cursor is on row "7" of level ${ORDERS}, which is hidden.`,
    ]);
    expect(brokenRules(at(withTotal, { at: "row", rowId: total }))).toEqual([
      `The cursor is on row "total" of level ${ROOT}, whose kind does not hold it there.`,
    ]);
    expect(brokenRules(at(rootLoaded.state, { at: "cell", rowId: rowA, colId: "total" }))).toEqual([
      `The cursor is on row "A" of level ${ROOT}, in column "total", which the level does not have.`,
    ]);
  });

  it("says a level has lost or gained an entry row, or does not list a new row it has", () => {
    const { customers: level, orders } = structure.levels;
    const taking = { ...structure, levels: { customers: { ...level, options: { canCreateDrafts: true } }, orders } };
    const source = createModelSource([customer("A", [])], { writableLevelNames: ["customers"] });
    const { state } = foldSession(createSession(taking, false, source), [{ kind: "answer" }, { kind: "answer" }]);
    expect(brokenRules(state)).toEqual([]);
    const loadRootLevel = (entryRowKey: string | null) => {
      const replaced = ListedRows.replaceNodes(
        ListedRows.create(ROOT, undefined, entryRowKey),
        WHOLE_LIST,
        { nodes: [customer("A", [])] },
        [],
        "every",
        null,
      );
      return replaced.ok ? state.rowsByLevel.set(ROOT, replaced.rows) : state.rowsByLevel;
    };
    expect(brokenRules({ ...state, rowsByLevel: loadRootLevel(null) })).toEqual([
      `Level ${ROOT} takes new rows and has 0 entry rows.`,
    ]);
    expect(brokenRules({ ...state, rowsByLevel: loadRootLevel("entry"), writableLevelNames: [] })).toContain(
      `Level ${ROOT} takes no new rows and has 1 entry rows.`,
    );
    // The own row has the key of the entry row.
    expect(brokenRules({ ...state, rowsByLevel: loadRootLevel("A") })).toContain(
      `Two rows of level ${ROOT} have the same id.`,
    );
    const { sync } = DataSync.addDraft(state.sync, ROOT, { rowKey: "new", values: {} });
    expect(brokenRules({ ...state, sync }).join("\n")).toMatch(/Level .* lists the new rows .*, and has .*new/);
  });

  it("says when an edit is open where the user cannot edit", () => {
    // No column of this schema has an editor, so `transition` opens none.
    const at = { at: "cell", rowId: rowA, colId: "name" } as const;
    const onName = Cursor.moveTo(rootLoaded.state.cursor, at, { focus: "keep", scroll: "keep" }).cursor;
    const { cursor } = Cursor.openEdit(onName, 1, { kind: "enter" }, "A");
    expect(brokenRules({ ...rootLoaded.state, cursor: onName })).toEqual([]);
    expect(brokenRules({ ...rootLoaded.state, cursor })).toEqual([
      "An edit is open, and the cursor is not on a cell that can be edited.",
    ]);
  });

  it("says when effects is not what allEffects gives, and that a disposed state lists none", () => {
    const [ticket] = [...effectTickets(expanded.state.effects)];
    expect(brokenRules({ ...expanded.state, effects: NO_EFFECTS })).toContain(
      `Effect ${ticket} is called for but not listed.`,
    );
    const disposed = advanceSession(expanded, { kind: "command", command: { do: "dispose" } }).state;
    expect(brokenRules({ ...disposed, effects: expanded.state.effects })).toContain(
      `Effect ${ticket} is listed but nothing calls for it.`,
    );
  });
});

function effectTickets(effects: typeof NO_EFFECTS): string[] {
  const tickets: string[] = [];
  effects.forEach((_effect, ticket) => tickets.push(ticket));
  return tickets;
}
