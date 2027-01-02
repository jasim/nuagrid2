// The range of highlighted cells, worked out from its two ends each time it is
// asked for. The cursor holds both: the cell it is on, and `Cursor.rangeStart`.
//
// `requests` and `selectors` both read the range, and the import matrix lets
// `selectors` read neither `movement` nor `requests`, so it is a module of its own.

import { Cursor, type CellLocation } from "../cursor";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type ColumnStructure } from "../open-levels";
import {
  isCellEditable,
  LevelPath,
  RowId,
  type ColId,
  type NavigationDirection,
  type RowNode,
  type SomeRows,
} from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** A rectangle of cells in one level. Every field is a plain value, so two views of the same range compare equal field by field. */
export type CellRange = {
  readonly path: LevelPath;
  /** Position of its first row among the listed rows of `path`. */
  readonly from: number;
  /** Position after that of its last row. */
  readonly to: number;
  /** Its first and last column, in schema order. They are the same in a range one column wide. */
  readonly firstColId: ColId;
  readonly lastColId: ColId;
};

/** A cell of the range with the value it shows, and the values of its row. */
export type CellInRange = {
  readonly rowId: RowId;
  readonly colId: ColId;
  readonly value: unknown;
  readonly rowValues: RowNode["values"];
};

/** A direction in which the end of a range can go. `next` and `previous`, which Tab means, are for the cursor alone. */
export type RangeDirection = Exclude<NavigationDirection, "next" | "previous">;

// ============================================================================
// Reads
// ============================================================================

/** Returns the range between `Cursor.rangeStart` and the cursor, the cursor's cell alone when there is no range, or `null` when the cursor is on no cell. */
export function cellRangeOf(state: StateOfRange): CellRange | null {
  const end = Cursor.locationOf(state.cursor);
  if (end.at !== "cell") return null;
  const start = Cursor.rangeStartOf(state.cursor) ?? end;
  const path = RowId.levelPath(end.rowId);
  const rows = state.rowsByLevel.get(path);
  if (rows === undefined) return null;
  const colIds = OpenLevels.columnsOf(state.openLevels, path).map(({ id }) => id);
  const [from, last] = inOrder(ListedRows.positionOf(rows, start.rowId), ListedRows.positionOf(rows, end.rowId));
  const [firstColumn, lastColumn] = inOrder(colIds.indexOf(start.colId), colIds.indexOf(end.colId));
  return { path, from, to: last + 1, firstColId: colIds[firstColumn], lastColId: colIds[lastColumn] };
}

/** Returns whether a cell of `rows` is in the range. The cursor's cell alone is not a range, though `cellRangeOf` returns it. */
export function isCellInRange(state: StateOfRange, rows: ListedRows, rowId: RowId, colId: ColId): boolean {
  const range = Cursor.rangeStartOf(state.cursor) && cellRangeOf(state);
  if (!range || range.path !== RowId.levelPath(rowId)) return false;
  if (!columnsOfRange(state, range).some(({ id }) => id === colId)) return false;
  const position = ListedRows.positionOf(rows, rowId);
  return position >= range.from && position < range.to;
}

/**
 * Returns the rows of the level at `path` with a cell that came into the range or left it between `before`
 * and `after`. Returns `"all"` when the level lists other rows than before, because positions cannot then be
 * compared, and when more than `MOST_ROWS_NAMED` rows that stand together came in or left.
 */
export function rowsEnteringOrLeavingRange(
  before: StateOfRange,
  after: StateOfRange,
  path: LevelPath,
): SomeRows<RowId> {
  const rowsBefore = before.rowsByLevel.get(path);
  const rowsAfter = after.rowsByLevel.get(path);
  if (!rowsBefore || !rowsAfter) return "all";
  const sequence = ListedRows.sequence(rowsAfter);
  if (ListedRows.sequence(rowsBefore) !== sequence) return "all";

  const rangeBefore = Cursor.rangeStartOf(before.cursor) && cellRangeOf(before);
  const rangeAfter = Cursor.rangeStartOf(after.cursor) && cellRangeOf(after);
  const hasSameColumns =
    rangeBefore?.firstColId === rangeAfter?.firstColId && rangeBefore?.lastColId === rangeAfter?.lastColId;
  const spans =
    rangeBefore && rangeAfter && hasSameColumns
      ? [inOrder(rangeBefore.from, rangeAfter.from), inOrder(rangeBefore.to, rangeAfter.to)]
      : [rangeBefore, rangeAfter].flatMap((range) => (range ? [[range.from, range.to] as const] : []));
  if (spans.some(([from, to]) => to - from > MOST_ROWS_NAMED)) return "all";
  return spans.flatMap(([from, to]) => ListedRows.referencesBetween(sequence, from, to).map(({ id }) => id));
}

/** Returns the cells of the range that `isCellEditable` allows, row by row. The blank row has none, because it is not a row yet. */
export function editableCellsOfRange(state: StateOfRange): readonly CellInRange[] {
  const range = cellRangeOf(state);
  const rows = range && state.rowsByLevel.get(range.path);
  if (!range || !rows) return [];
  const canWriteLevel = state.writableLevelNames.includes(LevelPath.levelName(range.path));
  const columns = columnsOfRange(state, range);
  return ListedRows.between(rows, range.from, range.to)
    .filter((row) => !ListedRows.isEntryRow(rows, row.id))
    .flatMap((row) => {
      const isRowBeingSaved = ListedRows.isRowBeingSaved(rows, row.id);
      return columns
        .filter((column) => isCellEditable(row, column, canWriteLevel, isRowBeingSaved))
        .map(({ id }) => ({ rowId: row.id, colId: id, value: row.values[id], rowValues: row.values }));
    });
}

/**
 * Returns where the end of the range at `at` goes for `direction`. It stays in
 * its level, stops at the edges, and passes over a row that cannot hold the
 * cursor, which the end of the range is. `pageRowCount` is how many rows `pageUp` and
 * `pageDown` go by.
 */
export function rangeEndInDirection(
  state: StateOfRange,
  at: CellLocation,
  direction: RangeDirection,
  pageRowCount: number,
): CellLocation {
  const path = RowId.levelPath(at.rowId);
  const rows = state.rowsByLevel.get(path);
  const columns = OpenLevels.columnsOf(state.openLevels, path);
  if (rows === undefined) return at;
  const inRow = (position: number, towards: "down" | "up"): CellLocation => ({
    ...at,
    rowId: rowIdNearestTo(rows, position, towards) ?? at.rowId,
  });
  const inColumn = (columnIndex: number): CellLocation => ({ ...at, colId: columns[columnIndex]?.id ?? at.colId });
  const position = ListedRows.positionOf(rows, at.rowId);
  const columnIndex = columns.findIndex(({ id }) => id === at.colId);
  switch (direction) {
    case "down":
      return inRow(position + 1, "down");
    case "up":
      return inRow(position - 1, "up");
    case "pageDown":
      return inRow(position + pageRowCount, "down");
    case "pageUp":
      return inRow(position - pageRowCount, "up");
    case "start":
      return inRow(0, "up");
    case "end":
      return inRow(ListedRows.count(rows) - 1, "down");
    case "right":
      return inColumn(columnIndex + 1);
    case "left":
      return inColumn(columnIndex - 1);
    case "rowStart":
      return inColumn(0);
    case "rowEnd":
      return inColumn(columns.length - 1);
  }
}

// ============================================================================
// Internal
// ============================================================================

/**
 * Above this many rows, invalidating the whole level is faster than naming each row. A Shift+click 50,000 rows
 * away took 35 ms with every row named and 8 ms without, and one 299,000 rows away overflowed the call stack.
 */
const MOST_ROWS_NAMED = 1_000;

/** The fields of the state that a range is worked out from. */
type StateOfRange = Pick<DraftGridState, "cursor" | "openLevels" | "rowsByLevel" | "writableLevelNames">;

/** Returns the columns of `range`, in schema order. */
function columnsOfRange(state: StateOfRange, range: CellRange): readonly ColumnStructure[] {
  const columns = OpenLevels.columnsOf(state.openLevels, range.path);
  const first = columns.findIndex(({ id }) => id === range.firstColId);
  const last = columns.findIndex(({ id }) => id === range.lastColId);
  return columns.slice(first, last + 1);
}

/**
 * Returns the first row from `position` on in the direction `towards` that can hold
 * the cursor on a cell. Where none is left before the edge, it is the last one before `position`.
 */
function rowIdNearestTo(rows: ListedRows, position: number, towards: "down" | "up"): RowId | undefined {
  const from = Math.max(0, Math.min(position, ListedRows.count(rows) - 1));
  return (
    ListedRows.nearestCursorRowId(rows, from, towards, "cell") ??
    ListedRows.nearestCursorRowId(rows, from, towards === "down" ? "up" : "down", "cell")
  );
}

function inOrder(a: number, b: number): readonly [number, number] {
  return a < b ? [a, b] : [b, a];
}
