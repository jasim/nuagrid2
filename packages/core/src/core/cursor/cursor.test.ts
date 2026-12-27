import { describe, expect, it } from "vitest";
import { LevelPath, RowId } from "../shared";
import { Cursor, type CursorLocation, type Placement } from "./index";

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
    expect(Cursor.locationOf(cursor)).toEqual({ at: "none" });
    expect(Cursor.colIdForLevel(cursor, "customers", [{ id: "name" }, { id: "city" }])).toBe("name");
  });

  it("reports every move with its placement, also one to where it already is, which keeps the same value", () => {
    const { cursor: onCity, changes: placed } = Cursor.moveTo(
      Cursor.create(),
      { at: "cell", rowId: acme, colId: "city" },
      press,
    );
    expect(placed).toEqual([
      { kind: "placed", from: { at: "none" }, to: { at: "cell", rowId: acme, colId: "city" }, placement: press },
    ]);
    const { cursor: again, changes: placedAgain } = Cursor.moveTo(
      onCity,
      { at: "cell", rowId: acme, colId: "city" },
      keep,
    );
    expect(again).toBe(onCity);
    expect(placedAgain).toEqual([
      { kind: "placed", from: Cursor.locationOf(onCity), to: Cursor.locationOf(onCity), placement: keep },
    ]);
  });

  it("remembers the column it last stood on in each level, by the level's name, and not for a cursor on a whole row", () => {
    const customerColumns = [{ id: "name" }, { id: "city" }];
    const orderColumns = [{ id: "total" }, { id: "status" }];
    let cursor = Cursor.moveTo(Cursor.create(), { at: "cell", rowId: acme, colId: "city" }, press).cursor;
    cursor = Cursor.moveTo(cursor, { at: "cell", rowId: order7, colId: "status" }, press).cursor;
    cursor = Cursor.moveTo(cursor, { at: "row", rowId: beta }, press).cursor;
    cursor = Cursor.moveTo(cursor, { at: "none" }, keep).cursor;
    expect(Cursor.colIdForLevel(cursor, "customers", customerColumns)).toBe("city");
    // Every customer's orders are one level by name, so they share what is remembered.
    expect(Cursor.colIdForLevel(cursor, "orders", orderColumns)).toBe("status");
    cursor = Cursor.moveTo(cursor, { at: "cell", rowId: order9OfBeta, colId: "total" }, press).cursor;
    cursor = Cursor.moveTo(cursor, { at: "none" }, keep).cursor;
    expect(Cursor.colIdForLevel(cursor, "orders", orderColumns)).toBe("total");
    expect(Cursor.colIdForLevel(cursor, "customers", customerColumns)).toBe("city");
  });
});

describe("the cursor on a row that gets another id", () => {
  it("is on the row under its new id, in the same column, and says so as no move; on another row it stays as it is", () => {
    const at: CursorLocation = { at: "cell", rowId: acme, colId: "city" };
    const { cursor } = Cursor.moveTo(Cursor.create(), at, press);
    const renamed = Cursor.renameRow(cursor, acme, beta);
    expect(Cursor.locationOf(renamed.cursor)).toEqual({ ...at, rowId: beta });
    expect(renamed.changes).toEqual([{ kind: "rowRenamed", from: at, to: { ...at, rowId: beta } }]);
    expect(Cursor.renameRow(cursor, beta, order7)).toEqual({ cursor, changes: [] });
  });
});

describe("the edit of a cursor", () => {
  const at: CursorLocation = { at: "cell", rowId: acme, colId: "city" };
  const onCity = Cursor.moveTo(Cursor.create(), at, press).cursor;
  const opened = Cursor.openEdit(onCity, 1, { kind: "enter" }, "Kochi");

  it("opens on the cursor's cell, keeps what is reported, and ends, with the cursor where it was", () => {
    expect(opened.changes).toEqual([{ kind: "editOpened", rowId: acme, colId: "city" }]);
    const reported = Cursor.reportEditValue(opened.cursor, { kind: "value", value: "Pune" });
    expect(reported.changes).toEqual([]);
    expect(Cursor.editOf(reported.cursor)).toEqual({
      opened: { editId: 1, start: { kind: "enter" } },
      startValue: "Kochi",
      reported: { kind: "value", value: "Pune" },
    });
    const ended = Cursor.endEdit(reported.cursor);
    expect(ended.changes).toEqual([{ kind: "editEnded", rowId: acme, colId: "city" }]);
    expect(Cursor.editOf(ended.cursor)).toBeNull();
    expect(Cursor.locationOf(ended.cursor)).toEqual(at);
  });

  it("opens on no other cursor, nor twice, and lets the cursor go nowhere until it has ended", () => {
    const onRow = Cursor.moveTo(onCity, { at: "row", rowId: acme }, press).cursor;
    for (const cursor of [Cursor.create(), onRow, opened.cursor])
      expect(() => Cursor.openEdit(cursor, 2, { kind: "enter" }, "")).toThrow();
    for (const to of [at, { at: "none" }] as const) expect(() => Cursor.moveTo(opened.cursor, to, keep)).toThrow();
    expect(() => Cursor.reportEditValue(onCity, { kind: "nothing" })).toThrow();
    expect(() => Cursor.endEdit(onCity)).toThrow();
  });
});

describe("Cursor.nextRowAfterRemoval, over plain rows as they were before a change", () => {
  // Orders 5 to 9 of Acme; `remaining` are those the change leaves listed and able to hold the cursor.
  const ordersOfAcme = LevelPath.child(customers, "acme", "orders");
  const keys = ["5", "6", "7", "8", "9"];
  const ids = keys.map((key) => RowId.createForEntity(ordersOfAcme, key));
  function nextRow(removedKey: string, remaining: readonly string[]) {
    const read: string[] = [];
    const next = Cursor.nextRowAfterRemoval({
      rowCount: keys.length,
      removedRowIndex: keys.indexOf(removedKey),
      remainingRowIdAt(rowIndex) {
        read.push(keys[rowIndex]!);
        return remaining.includes(keys[rowIndex]!) ? ids[rowIndex] : undefined;
      },
    });
    return { next, read };
  }

  it("goes to the next remaining row, past those that left, and reads no row beyond it", () => {
    expect(nextRow("6", ["5", "9"])).toEqual({ next: { kind: "row", rowId: ids[4] }, read: ["7", "8", "9"] });
  });

  it("goes to the nearest remaining row before when none after stays", () => {
    expect(nextRow("8", ["5", "6"])).toEqual({ next: { kind: "row", rowId: ids[1] }, read: ["9", "7", "6"] });
    expect(nextRow("9", ["5"]).next).toEqual({ kind: "row", rowId: ids[0] });
  });

  it("goes to the master row when no row of the list remains", () => {
    expect(nextRow("7", [])).toEqual({ next: { kind: "masterRow" }, read: ["8", "9", "6", "5"] });
  });
});

describe("Cursor.colIdForLevel", () => {
  const columns = [{ id: "name" }, { id: "city" }, { id: "total" }];
  const onTotal = Cursor.moveTo(Cursor.create(), { at: "cell", rowId: order7, colId: "total" }, press).cursor;

  it("is the column remembered for the level while the level has it", () => {
    const remembered = Cursor.moveTo(Cursor.create(), { at: "cell", rowId: acme, colId: "city" }, press).cursor;
    const thenOrder = Cursor.moveTo(remembered, { at: "cell", rowId: order7, colId: "total" }, press).cursor;
    expect(Cursor.colIdForLevel(thenOrder, "customers", columns)).toBe("city");
    expect(Cursor.colIdForLevel(thenOrder, "customers", [{ id: "name" }, { id: "total" }])).toBe("total");
  });

  it("is else the column the cursor is on, if the level has it, else the level's first, and none for a level without columns", () => {
    expect(Cursor.colIdForLevel(onTotal, "customers", columns)).toBe("total");
    expect(Cursor.colIdForLevel(onTotal, "customers", [{ id: "name" }])).toBe("name");
    expect(Cursor.colIdForLevel(Cursor.create(), "customers", columns)).toBe("name");
    expect(Cursor.colIdForLevel(onTotal, "customers", [])).toBeUndefined();
  });
});
