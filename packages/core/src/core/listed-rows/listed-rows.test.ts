import { describe, expect, it } from "vitest";
import { NodeArrangement, NodeTable } from "../node-table";
import { LevelPath, RowId, type CellWriteState, type PendingWrites, type RowNode, type Saved } from "../shared";
import { ListedRows } from "./index";

const orders = LevelPath.root("orders");
const order = (rowKey: string, total: number, status = "open"): RowNode => ({
  rowKey,
  levelName: "orders",
  values: { total, status },
});
const idOf = (rowKey: string) => RowId.createForEntity(orders, rowKey);

const SAVING: CellWriteState = { status: "saving" };
/** A write to each total that is not saved. */
const pendingTotals = (totals: Readonly<Record<string, number>>, state: CellWriteState = SAVING): PendingWrites => ({
  cells: new Map(
    Object.entries(totals).map(([rowKey, value], writeId) => [rowKey, new Map([["total", { writeId, value, state }]])]),
  ),
  removes: new Map(),
  drafts: [],
});
const NOTHING_PENDING = pendingTotals({});
const ROW_7: ReadonlySet<string> = new Set(["7"]);
const savedTotal = (rowKey: string, total: number): Saved => ({
  kind: "values",
  path: orders,
  rowKey,
  values: { total },
});

/** The rows after an answer that brings `nodes`. */
function answered(rows: ListedRows, nodes: unknown, savedMeanwhile?: readonly Saved[]): ListedRows {
  const made = ListedRows.replaceNodes(rows, nodes, savedMeanwhile);
  if (!made.ok) throw made.error;
  return made.rows;
}
const NOT_LOADED = ListedRows.create(orders);
const loaded = answered(NOT_LOADED, [order("7", 10), order("8", 30)]);
const totalsOf = (rows: ListedRows) =>
  ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id, values }) => [RowId.rowKey(id), values.total]);

describe("a save the data source confirmed", () => {
  it("is in the row from then on, whose other values stay", () => {
    const { rows, change } = ListedRows.putSaved(loaded, savedTotal("7", 20));
    expect(ListedRows.byId(rows, idOf("7"))?.values).toEqual({ total: 20, status: "open" });
    expect(change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.nodeById(rows, idOf("8"))).toBe(ListedRows.nodeById(loaded, idOf("8")));
    expect(ListedRows.sequence(rows)).toBe(ListedRows.sequence(loaded));
  });

  it("does not load a level that no answer has loaded, and adds no row to one", () => {
    expect(ListedRows.putSaved(NOT_LOADED, savedTotal("7", 20))).toEqual({ rows: NOT_LOADED, change: null });
    expect(ListedRows.isLoaded(NOT_LOADED)).toBe(false);
    expect(ListedRows.putSaved(loaded, savedTotal("9", 20)).rows).toBe(loaded);
  });

  it("is put on an answer that may have been read before it", () => {
    const saved = ListedRows.putSaved(loaded, savedTotal("7", 20)).rows;
    expect(
      totalsOf(answered(saved, [order("7", 15), order("8", 31)], [savedTotal("7", 18), savedTotal("7", 20)])),
    ).toEqual([
      ["7", 20],
      ["8", 31],
    ]);
    // An answer to a later request says what the row has.
    expect(totalsOf(answered(saved, [order("7", 15)]))).toEqual([["7", 15]]);
  });

  it("leaves the row where it is in a sorted list, until the data source sorts it again", () => {
    const made = NodeTable.create([order("7", 10), order("8", 30)]);
    if (!made.ok) throw new Error(made.problem);
    const byTotal = NodeArrangement.arrange(made.table, {
      compare: (a, b) => Number(a.values.total) - Number(b.values.total),
    });
    const { rows, change } = ListedRows.putSaved(answered(NOT_LOADED, byTotal), savedTotal("7", 40));
    expect(totalsOf(rows)).toEqual([
      ["7", 40],
      ["8", 30],
    ]);
    expect(change).toEqual({ kind: "values", rowIds: [idOf("7")] });
  });
});

describe("a write that is not saved", () => {
  it("is read in the row while it is pending, wherever the row is read, and leaves nothing behind", () => {
    const written = ListedRows.replacePending(loaded, pendingTotals({ 7: 20 }), ROW_7);
    expect(written.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(totalsOf(written.rows)).toEqual([
      ["7", 20],
      ["8", 30],
    ]);
    expect(ListedRows.byId(written.rows, idOf("7"))?.values).toEqual({ total: 20, status: "open" });
    expect(ListedRows.nodeById(written.rows, idOf("7"))?.values.total).toBe(20);

    const cancelled = ListedRows.replacePending(written.rows, NOTHING_PENDING, ROW_7);
    expect(cancelled.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.nodeById(cancelled.rows, idOf("7"))).toBe(ListedRows.nodeById(loaded, idOf("7")));
  });

  it("is told apart by where it stands, and a row whose values are the same stays the same object", () => {
    const written = ListedRows.replacePending(loaded, pendingTotals({ 7: 20 }), ROW_7).rows;
    expect(ListedRows.pendingCellAt(written, idOf("7"), "total")).toEqual({ writeId: 0, value: 20, state: SAVING });
    expect(ListedRows.pendingCellAt(written, idOf("7"), "status")).toBeUndefined();
    expect(ListedRows.pendingCellAt(written, idOf("8"), "total")).toBeUndefined();

    const refusal: CellWriteState = { status: "refused", reason: "too low" };
    const refused = ListedRows.replacePending(written, pendingTotals({ 7: 20 }, refusal), ROW_7);
    expect(refused.change).toEqual({ kind: "values", rowIds: [idOf("7")] });
    expect(ListedRows.pendingCellAt(refused.rows, idOf("7"), "total")?.state).toBe(refusal);
    expect(ListedRows.nodeById(refused.rows, idOf("7"))).toBe(ListedRows.nodeById(written, idOf("7")));
  });

  it("stays over the rows of the next answer, and adds none for a row that went", () => {
    const written = ListedRows.replacePending(loaded, pendingTotals({ 7: 20 }), ROW_7).rows;
    expect(totalsOf(answered(written, [order("8", 31), order("7", 11)]))).toEqual([
      ["8", 31],
      ["7", 20],
    ]);
    const gone = answered(written, [order("8", 30)]);
    expect(totalsOf(gone)).toEqual([["8", 30]]);
    expect(ListedRows.byId(gone, idOf("7"))).toBeUndefined();
    expect(totalsOf(answered(gone, [order("7", 11)]))).toEqual([["7", 20]]);
  });

  it("waits for the rows of a level that has none yet", () => {
    const written = ListedRows.create(orders, pendingTotals({ 7: 20 }));
    expect(ListedRows.isLoaded(written)).toBe(false);
    expect(totalsOf(answered(written, [order("7", 10)]))).toEqual([["7", 20]]);
  });
});
