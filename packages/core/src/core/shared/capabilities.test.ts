import { describe, expect, it } from "vitest";
import { canHoldCursor, capabilitiesFor, ROW_KINDS } from "./index";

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
