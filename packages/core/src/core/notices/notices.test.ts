import { describe, expect, it } from "vitest";
import { READ_ONLY } from "../../../testing/source-abilities";
import { Cursor, type CursorLocation, type Placement } from "../cursor";
import { LevelPath, RowId } from "../shared";
import { createGridState, type GridChange } from "../transition";
import { noticesOf } from "./index";

const customers = LevelPath.root("customers");
const start = createGridState(
  { rootLevelName: "customers", levels: { customers: { columns: [{ id: "name" }], childLevels: [] } } },
  false,
  READ_ONLY,
);
const nameCellLocation = (rowKey: string): CursorLocation => ({
  at: "cell",
  rowId: RowId.createForEntity(customers, rowKey),
  colId: "name",
});
const keep: Placement = { focus: "keep", scroll: "keep" };

/** The notices of one transition that moves a cursor on Acme's name to each of `locations` in turn, as a page turn moves it twice. */
function noticesOfMoves(...locations: readonly CursorLocation[]) {
  const before = { ...start, cursor: Cursor.moveTo(start.cursor, nameCellLocation("acme"), keep).cursor };
  const changes: GridChange[] = [];
  let { cursor } = before;
  for (const location of locations) {
    const { cursor: next, changes: moved } = Cursor.moveTo(cursor, location, keep);
    cursor = next;
    for (const change of moved) changes.push({ kind: "cursor", change });
  }
  return noticesOf(before, { ...before, cursor }, changes, "result");
}

describe("noticesOf a cursor that moves twice in one transition", () => {
  it("tells of it once, with where it ended", () => {
    expect(noticesOfMoves(nameCellLocation("beta"), nameCellLocation("gamma"))).toEqual([
      { kind: "cursorChanged", location: nameCellLocation("gamma") },
    ]);
  });

  it("tells of nothing when it ended where it began", () => {
    expect(noticesOfMoves(nameCellLocation("beta"), nameCellLocation("acme"))).toEqual([]);
  });
});
