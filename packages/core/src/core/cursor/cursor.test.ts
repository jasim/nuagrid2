import { describe, expect, it } from "vitest";
import { LevelPath, RowId } from "../shared";
import { Cursor, type Placement } from "./index";

const customers = LevelPath.root("customers");
const acme = RowId.createForEntity(customers, "acme");
const beta = RowId.createForEntity(customers, "beta");
const order7 = RowId.createForEntity(LevelPath.child(customers, "acme", "orders"), "7");
const order9OfBeta = RowId.createForEntity(LevelPath.child(customers, "beta", "orders"), "9");
const press: Placement = { focus: "take", scroll: "keep" };
const keep: Placement = { focus: "keep", scroll: "keep" };

describe("Cursor", () => {
  it("starts nowhere, remembering no column", () => {
    const cursor = Cursor.create();
    expect(Cursor.positionOf(cursor)).toEqual({ at: "none" });
    expect(Cursor.columnFor(cursor, "customers")).toBeUndefined();
  });

  it("reports every move with its placement, also one to where it already is, which keeps the same value", () => {
    const [onCity, placed] = Cursor.moveTo(Cursor.create(), { at: "cell", rowId: acme, colId: "city" }, press);
    expect(placed).toEqual([{ kind: "placed", from: { at: "none" }, to: { at: "cell", rowId: acme, colId: "city" }, placement: press }]);
    const [again, placedAgain] = Cursor.moveTo(onCity, { at: "cell", rowId: acme, colId: "city" }, keep);
    expect(again).toBe(onCity);
    expect(placedAgain).toEqual([{ kind: "placed", from: Cursor.positionOf(onCity), to: Cursor.positionOf(onCity), placement: keep }]);
  });

  it("remembers the column it last stood on in each level, by the level's name, and not for a cursor on a whole row", () => {
    let cursor = Cursor.moveTo(Cursor.create(), { at: "cell", rowId: acme, colId: "city" }, press)[0];
    cursor = Cursor.moveTo(cursor, { at: "cell", rowId: order7, colId: "total" }, press)[0];
    cursor = Cursor.moveTo(cursor, { at: "row", rowId: beta }, press)[0];
    cursor = Cursor.moveTo(cursor, { at: "none" }, keep)[0];
    expect(Cursor.columnFor(cursor, "customers")).toBe("city");
    // Every customer's orders are one level by name, so they share what is remembered.
    expect(Cursor.columnFor(cursor, "orders")).toBe("total");
    cursor = Cursor.moveTo(cursor, { at: "cell", rowId: order9OfBeta, colId: "status" }, press)[0];
    expect(Cursor.columnFor(cursor, "orders")).toBe("status");
    expect(Cursor.columnFor(cursor, "customers")).toBe("city");
  });
});
