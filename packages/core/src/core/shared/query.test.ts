import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { queryEquals, toggleSortInQuery, type Query } from "./index";

describe("queryEquals", () => {
  const createDueQuery = (day: string, status = "open"): Query => ({
    sort: [{ colId: "amount", direction: "descending" }],
    filter: {
      conditions: [
        { colId: "due", operator: "gte", value: Temporal.PlainDate.from(day) },
        { colId: "status", operator: "in", values: [status, "late"] },
      ],
      search: null,
    },
    region: { country: "NO", cities: ["Oslo", "Bergen"] },
  });

  it("compares nested data by content", () => {
    expect(queryEquals(createDueQuery("2026-12-01"), createDueQuery("2026-12-01"))).toBe(true);
    expect(queryEquals(createDueQuery("2026-12-01"), createDueQuery("2026-12-01", "paid"))).toBe(false);
  });

  it("tells two different dates apart, also in a field of the app's own", () => {
    expect(queryEquals(createDueQuery("2026-12-01"), createDueQuery("2026-12-02"))).toBe(false);
    const since = (day: string): Query => ({ since: Temporal.PlainDate.from(day) });
    expect(queryEquals(since("2026-12-01"), since("2026-12-01"))).toBe(true);
    expect(queryEquals(since("2026-12-01"), since("2026-12-02"))).toBe(false);
  });

  it("takes a missing field as equal to an undefined one", () => {
    expect(queryEquals({ region: "north" }, { region: "north", sort: undefined })).toBe(true);
    expect(queryEquals({}, { sort: [] })).toBe(false);
  });
});

describe("toggleSortInQuery", () => {
  const query: Query = { filter: { conditions: [], search: "kettle" }, region: "north" };

  it("sorts ascending, then descending, then not at all, and keeps the other fields", () => {
    const ascending = toggleSortInQuery(query, "amount");
    expect(ascending).toEqual({ ...query, sort: [{ colId: "amount", direction: "ascending" }] });
    const descending = toggleSortInQuery(ascending, "amount");
    expect(descending).toEqual({ ...query, sort: [{ colId: "amount", direction: "descending" }] });
    expect(queryEquals(toggleSortInQuery(descending, "amount"), query)).toBe(true);
  });

  it("starts ascending on another column, and sorts by that column alone", () => {
    const byAmount = toggleSortInQuery(toggleSortInQuery(query, "amount"), "amount");
    expect(toggleSortInQuery(byAmount, "date").sort).toEqual([{ colId: "date", direction: "ascending" }]);
  });

  it("adds a column after the others, turns it in its place, and then takes it out", () => {
    const sortText = ({ sort }: Query) => (sort ?? []).map((by) => `${by.colId} ${by.direction}`).join(", ");
    const byDateAndAmount = toggleSortInQuery(toggleSortInQuery(query, "date"), "amount", "kept");
    expect(sortText(byDateAndAmount)).toBe("date ascending, amount ascending");
    const withDateTurned = toggleSortInQuery(byDateAndAmount, "date", "kept");
    expect(sortText(withDateTurned)).toBe("date descending, amount ascending");
    const byAmount = toggleSortInQuery(withDateTurned, "date", "kept");
    expect(sortText(byAmount)).toBe("amount ascending");
    const byNothing = toggleSortInQuery(toggleSortInQuery(byAmount, "amount", "kept"), "amount", "kept");
    expect(queryEquals(byNothing, query)).toBe(true);
  });
});
