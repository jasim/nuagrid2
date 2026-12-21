import { describe, expect, it } from "vitest";
import { canHoldCursor, capabilitiesFor, ROW_KINDS } from "./index";

describe("canHoldCursor", () => {
  // A collapse puts the cursor on the collapsed customer, and a closed list of
  // orders puts it on that customer, without asking `canHoldCursor`: both rows
  // have details. That is right only while every kind that can have details
  // holds the cursor on a cell and on the whole row.
  it("holds the cursor on a cell and on the whole row for every kind that can have details", () => {
    const kindsWithDetails = ROW_KINDS.filter((kind) => capabilitiesFor(kind).expansion === "toggle");

    expect(kindsWithDetails).not.toHaveLength(0);
    for (const kind of kindsWithDetails) {
      expect([kind, canHoldCursor(kind, "cell"), canHoldCursor(kind, "row")]).toEqual([kind, true, true]);
    }
  });
});
