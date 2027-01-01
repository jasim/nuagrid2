import { describe, expect, it } from "vitest";
import { LevelPath, RowId, type Query } from "../shared";
import { OpenLevels, type GridStructure, type RowQuestions } from "./index";

const structure: GridStructure = {
  rootLevelName: "orders",
  levels: {
    orders: { columns: [], childLevels: ["lines"] },
    lines: { columns: [], childLevels: [] },
  },
};
const orders = LevelPath.root("orders");
const order5 = RowId.createForEntity(orders, "5");
const order7 = RowId.createForEntity(orders, "7");
const linesOf5 = LevelPath.child(orders, "5", "lines");
const linesOf7 = LevelPath.child(orders, "7", "lines");

const byAmount: Query = { sort: [{ colId: "amount", direction: "descending" }] };
const byDate: Query = { sort: [{ colId: "date", direction: "ascending" }] };

/** Answers for an orders level that has `rowIds`, each one mounted and expanded. */
const expandedRows = (...rowIds: readonly RowId[]): RowQuestions => ({
  mountedAndExpandedAmong: () => rowIds,
  canExpandDetails: (rowId) => rowIds.includes(rowId),
});
const listOrders = (levels: OpenLevels, ...rowIds: readonly RowId[]) =>
  OpenLevels.followRows(levels, orders, expandedRows(...rowIds), "all").openLevels;

/** The query and the page that the level at `path` asks for. */
const asked = (levels: OpenLevels, path: LevelPath) => ({
  query: OpenLevels.queryOf(levels, path),
  page: OpenLevels.pageOf(levels, path),
});

describe("the query and the page of a level", () => {
  it("are empty and page 1 when the host gave none", () => {
    const levels = listOrders(OpenLevels.create(structure), order5);
    expect(asked(levels, orders)).toEqual({ query: {}, page: { number: 1 } });
    expect(asked(levels, linesOf5)).toEqual({ query: {}, page: { number: 1 } });
  });

  it("are the ones the host gave for the level's name, when it opens", () => {
    const levels = listOrders(OpenLevels.create(structure, { lines: byAmount }, { orders: { number: 3 } }), order5);
    expect(asked(levels, orders)).toEqual({ query: {}, page: { number: 3 } });
    expect(asked(levels, linesOf5)).toEqual({ query: byAmount, page: { number: 1 } });
  });

  it("change for one level and not for another of the same name", () => {
    const opened = listOrders(OpenLevels.create(structure), order5, order7);
    const levels = OpenLevels.setPage(OpenLevels.setQuery(opened, linesOf5, byAmount), linesOf5, { number: 2 });
    expect(asked(levels, linesOf5)).toEqual({ query: byAmount, page: { number: 2 } });
    expect(asked(levels, linesOf7)).toEqual({ query: {}, page: { number: 1 } });
  });

  it("is the initial query until another is set, and again once it is set back", () => {
    const opened = listOrders(OpenLevels.create(structure, { lines: byAmount }), order5);
    expect(OpenLevels.hasInitialQuery(opened, linesOf5)).toBe(true);
    const changed = OpenLevels.setQuery(opened, linesOf5, byDate);
    expect(OpenLevels.hasInitialQuery(changed, linesOf5)).toBe(false);
    expect(OpenLevels.hasInitialQuery(OpenLevels.setQuery(changed, linesOf5, { ...byAmount }), linesOf5)).toBe(true);
  });

  it("go back to page 1 with a new query", () => {
    const onPage3 = OpenLevels.setPage(OpenLevels.create(structure), orders, { number: 3 });
    expect(asked(OpenLevels.setQuery(onPage3, orders, byDate), orders)).toEqual({ query: byDate, page: { number: 1 } });
  });

  it("stay when levels open under the level", () => {
    const sorted = OpenLevels.setPage(OpenLevels.setQuery(OpenLevels.create(structure), orders, byDate), orders, {
      number: 2,
    });
    expect(asked(listOrders(sorted, order5), orders)).toEqual({ query: byDate, page: { number: 2 } });
  });

  it("start afresh when the level's row leaves the list and comes back", () => {
    const opened = listOrders(OpenLevels.create(structure, { lines: byAmount }), order5);
    const changed = OpenLevels.setPage(OpenLevels.setQuery(opened, linesOf5, byDate), linesOf5, { number: 2 });
    const left = listOrders(changed, order7);
    expect(OpenLevels.isOpen(left, linesOf5)).toBe(false);
    expect(asked(listOrders(left, order5), linesOf5)).toEqual({ query: byAmount, page: { number: 1 } });
  });
});
