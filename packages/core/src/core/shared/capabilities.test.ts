import { describe, expect, it } from "vitest";
import { canHoldCursor, capabilitiesFor, ROW_KINDS, summingOfCell } from "./index";

describe("canHoldCursor", () => {
  // A collapse puts the cursor on the collapsed customer or heading, and a closed
  // list of orders puts it on their customer, without asking `canHoldCursor`: each
  // is a row that can be expanded. That is right only while every kind that can be
  // holds the cursor on a cell and on the whole row.
  it("holds the cursor on a cell and on the whole row for every kind that can be expanded", () => {
    const expandableKinds = ROW_KINDS.filter((kind) => capabilitiesFor(kind).expansion !== "none");

    expect(expandableKinds).toContain("group-header");
    for (const kind of expandableKinds) {
      expect([kind, canHoldCursor(kind, "cell"), canHoldCursor(kind, "row")]).toEqual([kind, true, true]);
    }
  });
});

describe("summingOfCell", () => {
  it("counts a record's and a new row's value as its own, or as a total in a column that is rolled up", () => {
    for (const kind of ["record", "draft"] as const) {
      expect(summingOfCell(kind, {})).toBe("own");
      expect(summingOfCell(kind, { aggregate: "average" })).toBe("own");
      expect(summingOfCell(kind, { isRolledUp: true })).toBe("total");
    }
  });

  it("counts a heading as a total only where it shows the sum of its rows", () => {
    expect(summingOfCell("group-header", { aggregate: "sum" })).toBe("total");
    for (const aggregate of ["average", "count", () => 0, undefined] as const)
      expect(summingOfCell("group-header", { aggregate, isRolledUp: true })).toBe("none");
  });

  it("never counts a summary or a static row", () => {
    for (const kind of ["summary", "static"] as const)
      expect(summingOfCell(kind, { aggregate: "sum", isRolledUp: true })).toBe("none");
  });
});
