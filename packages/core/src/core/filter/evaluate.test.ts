import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import {
  createColumnFilter,
  createFilterPredicate,
  type FilterCondition,
  type FilterType,
  type LevelFilter,
} from "./index";

const createColumn = (id: string, type: FilterType, format = (value: unknown) => String(value ?? "")) => ({
  id,
  filter: createColumnFilter({ type, format }),
});
const priorities: Readonly<Record<string, string>> = { h: "High", l: "Low" };
const filteredColumns = [
  createColumn("customer", "text"),
  createColumn("amount", "number"),
  createColumn("due", "date"),
  createColumn("placedAt", "timestamp"),
  createColumn("isPaid", "boolean"),
  createColumn("priority", "select", (value) => priorities[String(value)] ?? ""),
  createColumn("owner", "lookup"),
];
const columns = [...filteredColumns, { id: "note" }];

const day = (text: string) => Temporal.PlainDate.from(text);
const time = (text: string) => Temporal.Instant.from(text);

/** The cells of column `colId`, one to a row, that meet a condition on it. */
function cellsKept(cells: readonly unknown[], condition: FilterCondition): readonly unknown[] {
  const isMatch = createFilterPredicate({ conditions: [condition], search: null }, columns);
  return cells.filter((cell) => isMatch({ [condition.colId]: cell }));
}

describe("createFilterPredicate, the operators of each column type", () => {
  it("text: ignores case, and compares the whole text but for the three that look inside it", () => {
    const customers = ["Acme Corp", "acme", "Bolt", "Corp of Acme"];
    const colId = "customer";
    expect(cellsKept(customers, { colId, operator: "contains", value: "ACME" })).toEqual([
      "Acme Corp",
      "acme",
      "Corp of Acme",
    ]);
    expect(cellsKept(customers, { colId, operator: "startswith", value: "ACME" })).toEqual(["Acme Corp", "acme"]);
    expect(cellsKept(customers, { colId, operator: "endswith", value: "ACME" })).toEqual(["acme", "Corp of Acme"]);
    expect(cellsKept(customers, { colId, operator: "eq", value: "ACME" })).toEqual(["acme"]);
    expect(cellsKept(customers, { colId, operator: "neq", value: "ACME" })).toEqual([
      "Acme Corp",
      "Bolt",
      "Corp of Acme",
    ]);
    expect(cellsKept(customers, { colId, operator: "in", values: ["ACME", "bolt"] })).toEqual(["acme", "Bolt"]);
    expect(cellsKept(customers, { colId, operator: "nin", values: ["ACME", "bolt"] })).toEqual([
      "Acme Corp",
      "Corp of Acme",
    ]);
  });

  it("text: compares what the cell shows, not the value it stores", () => {
    const country = createColumn("country", "text", (value) => (value === "NO" ? "Norway" : ""));
    const isKept = (operator: "eq" | "contains", value: string) =>
      createFilterPredicate({ conditions: [{ colId: "country", operator, value }], search: null }, [country])({
        country: "NO",
      });
    expect(isKept("eq", "norway")).toBe(true);
    expect(isKept("contains", "way")).toBe(true);
    expect(isKept("eq", "no")).toBe(false);
  });

  it("number: compares as numbers, also a cell that holds numeric text", () => {
    const amounts = [9, "10", 100, "ten"];
    const colId = "amount";
    expect(cellsKept(amounts, { colId, operator: "eq", value: 10 })).toEqual(["10"]);
    expect(cellsKept(amounts, { colId, operator: "neq", value: 10 })).toEqual([9, 100, "ten"]);
    expect(cellsKept(amounts, { colId, operator: "gt", value: 10 })).toEqual([100]);
    expect(cellsKept(amounts, { colId, operator: "gte", value: 10 })).toEqual(["10", 100]);
    expect(cellsKept(amounts, { colId, operator: "lt", value: 10 })).toEqual([9]);
    expect(cellsKept(amounts, { colId, operator: "lte", value: 10 })).toEqual([9, "10"]);
    expect(cellsKept(amounts, { colId, operator: "in", values: [9, 100] })).toEqual([9, 100]);
    expect(cellsKept(amounts, { colId, operator: "nin", values: [9, 100] })).toEqual(["10", "ten"]);
  });

  it("date: compares calendar days, given as dates or as text", () => {
    const [first, second, third] = ["2026-11-30", day("2026-12-01"), "2026-12-02"];
    const days = [first, second, third, "soon"];
    const value = day("2026-12-01");
    const colId = "due";
    expect(cellsKept(days, { colId, operator: "eq", value })).toEqual([second]);
    expect(cellsKept(days, { colId, operator: "neq", value })).toEqual([first, third, "soon"]);
    expect(cellsKept(days, { colId, operator: "gt", value })).toEqual([third]);
    expect(cellsKept(days, { colId, operator: "gte", value })).toEqual([second, third]);
    expect(cellsKept(days, { colId, operator: "lt", value })).toEqual([first]);
    expect(cellsKept(days, { colId, operator: "lte", value })).toEqual([first, second]);
  });

  it("timestamp: compares moments, whatever the offset they are written with", () => {
    const [before, same, after] = ["2026-12-01T09:59:59Z", "2026-12-01T12:00:00+02:00", time("2026-12-01T10:00:01Z")];
    const times = [before, same, after, "soon"];
    const value = time("2026-12-01T10:00:00Z");
    const colId = "placedAt";
    expect(cellsKept(times, { colId, operator: "gt", value })).toEqual([after]);
    expect(cellsKept(times, { colId, operator: "gte", value })).toEqual([same, after]);
    expect(cellsKept(times, { colId, operator: "lt", value })).toEqual([before]);
    expect(cellsKept(times, { colId, operator: "lte", value })).toEqual([before, same]);
  });

  it("boolean, select and lookup: compare the stored value, and tell a number from its text", () => {
    expect(cellsKept([true, false], { colId: "isPaid", operator: "eq", value: false })).toEqual([false]);
    expect(cellsKept(["h", "l"], { colId: "priority", operator: "in", values: ["h"] })).toEqual(["h"]);
    expect(cellsKept(["h", "l"], { colId: "priority", operator: "nin", values: ["h"] })).toEqual(["l"]);
    expect(cellsKept([7, "7", 8], { colId: "owner", operator: "in", values: [7] })).toEqual([7]);
    expect(cellsKept([7, "7", 8], { colId: "owner", operator: "nin", values: [7] })).toEqual(["7", 8]);
  });

  it("an empty cell matches `isnull`, `neq` and `nin` alone, in a column of any type", () => {
    const operands = {
      text: "acme",
      number: 0,
      date: day("2026-12-01"),
      timestamp: time("2026-12-01T10:00:00Z"),
      boolean: false,
      select: "h",
      lookup: 7,
    } satisfies Record<FilterType, unknown>;
    for (const { id: colId, filter } of filteredColumns) {
      const value = operands[filter.type];
      for (const operator of filter.operators) {
        // Each operator reads the field that it takes, and leaves the other.
        const condition = { colId, operator, value, values: [value] } as FilterCondition;
        const matchesEmpty = operator === "isnull" || operator === "neq" || operator === "nin";
        const empties = filter.type === "text" ? [null, undefined, ""] : [null, undefined];
        expect(cellsKept(empties, condition), `${colId} ${operator}`).toEqual(matchesEmpty ? empties : []);
      }
      expect(cellsKept([null, value], { colId, operator: "isnull" }), colId).toEqual([null]);
      expect(cellsKept([null, value], { colId, operator: "isnotnull" }), colId).toEqual([value]);
    }
  });
});

describe("createFilterPredicate, the whole filter", () => {
  const orders = [
    { id: 1, customer: "Acme", priority: "h", amount: 10, note: "fragile" },
    { id: 2, customer: "Acme", priority: "l", amount: 50 },
    { id: 3, customer: "Bolt", priority: "h", amount: 90 },
  ];
  const idsKept = (filter: Partial<LevelFilter>) =>
    orders.filter(createFilterPredicate({ conditions: [], search: null, ...filter }, columns)).map(({ id }) => id);

  it("keeps the rows that meet every condition, two on one column too, and every row for an empty filter", () => {
    const above10: FilterCondition = { colId: "amount", operator: "gt", value: 10 };
    const below90: FilterCondition = { colId: "amount", operator: "lt", value: 90 };
    expect(idsKept({ conditions: [above10, below90] })).toEqual([2]);
    expect(idsKept({ conditions: [above10], search: "high" })).toEqual([3]);
    expect(idsKept({})).toEqual([1, 2, 3]);
    expect(idsKept({ search: "  " })).toEqual([1, 2, 3]);
  });

  it("finds the two words of a search in two columns, by the text the cells show", () => {
    expect(idsKept({ search: "HIGH  acme" })).toEqual([1]);
    expect(idsKept({ search: "acme bolt" })).toEqual([]);
  });

  it("does not search a column that has no filter", () => {
    expect(idsKept({ search: "fragile" })).toEqual([]);
  });

  it("throws and names the column for a condition that the column cannot answer", () => {
    const filterBy = (condition: FilterCondition) => () => idsKept({ conditions: [condition] });
    expect(filterBy({ colId: "colour", operator: "eq", value: "red" })).toThrow(/Column "colour"/);
    expect(filterBy({ colId: "note", operator: "eq", value: "fragile" })).toThrow(/Column "note"/);
    expect(filterBy({ colId: "due", operator: "contains", value: "12" })).toThrow(/Column "due".*"contains"/);
    expect(filterBy({ colId: "amount", operator: "gte", value: "10" })).toThrow(/Column "amount".*string "10"/);
    expect(filterBy({ colId: "owner", operator: "in", values: [7, true] })).toThrow(/Column "owner".*boolean "true"/);
  });
});
