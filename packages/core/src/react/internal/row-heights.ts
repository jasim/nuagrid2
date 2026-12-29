// The heights of the rows of one list, in px, from which a renderer knows which
// rows are in view and how tall the rows it leaves out are.
//
// Nearly all rows of a list are equally tall, so `RowHeights` keeps one usual
// height, and beside it only the rows that were seen to differ. The orders, where
// order 12 is expanded and the 9 lines under it are 310 px tall with their heading:
//
//   usual height: 33    differing: order 12, 33 + 310
//
// The usual height is that of the first row that was measured, and it is not taken
// again. In a list that opens with a summary row, which the stock CSS draws 1 px
// taller than other rows, every other row that was seen is therefore kept as one
// that differs, and the list is 1 px too tall for each row not seen yet.
//
// A row that was never measured is taken to be as tall as the usual one, and any
// other row as tall as when it was last measured. An offset is therefore an estimate
// where rows above it were never mounted, or changed while they were not mounted, as
// when Collapse All collapses orders that were expanded one by one. The estimate is
// corrected when those rows are mounted and measured again.
//
// Rows that differ are kept by id, so a sort does not give their height to other
// rows. Offsets need them in the order of the list. `arrange` puts them in that
// order at the first read after the sequence or a height changed, and no other
// read costs more than a binary search over them. Nothing goes through the list.
//
// Nothing here reads the DOM. The caller measures the mounted rows.

import { ListedRows, type RowSequence } from "../../core/listed-rows";
import type { RowId } from "../../core/shared";

/** What a mounted row measures. */
export type MeasuredRow = {
  readonly rowId: RowId;
  /** The row without the levels under it. 0 where the page has no layout. */
  readonly rowHeight: number;
  /**
   * The levels open under the row, together: 0 when it shows none, and `"loading"`
   * while one of them loads its first rows (`LevelView.status` is `"initialLoading"`)
   * or has not measured itself (`RowHeights.isMeasured`).
   * A level whose first fetch failed is measured, and has the height of its message.
   */
  readonly detailsHeight: number | "loading";
  /** How far away from the top of the window the row was, in px. The farther, the less exact its heights are (`isSameHeight`). */
  readonly distance: number;
};

/** The heights of one list. A caller keeps one for as long as the list is mounted. */
export class RowHeights {
  /** Null until a row was measured. */
  private measuredRowHeight: number | null = null;
  private areUsualHeightsMeasured = false;
  /** 0 until the details of a row were measured. */
  private measuredDetailsHeight = 0;
  private readonly differing = new Map<RowId, MeasuredRow>();
  /** Null when a height changed since it was made. */
  private arranged: ArrangedRows | null = null;

  /** `areDetailsExpandedByDefault` is that of the list's `LevelView`. */
  constructor(private areDetailsExpandedByDefault: boolean) {}

  /**
   * Whether the usual heights are no guess any more and the page was rendered with them.
   * That is so once `store` was given the heights that it had already, among them the
   * height of some row's details if any row shows details.
   */
  isMeasured(): boolean {
    return this.areUsualHeightsMeasured;
  }

  /** The height of a row that was not measured, without its details. */
  usualRowHeight(): number {
    return this.measuredRowHeight ?? UNMEASURED_ROW_HEIGHT;
  }

  /** The height of a row that was not measured. It includes details where rows start expanded. */
  usualHeight(): number {
    return this.usualRowHeight() + (this.areDetailsExpandedByDefault ? this.measuredDetailsHeight : 0);
  }

  /**
   * The height at which to draw the details of a row while they load, so that the
   * list does not grow when they arrive. 0 until the details of some row were measured.
   */
  usualDetailsHeight(): number {
    return this.measuredDetailsHeight;
  }

  /** From the top of the list to the top of the row at `position`, or to the end of the list for a `position` past it. */
  offsetOf(sequence: RowSequence, position: number): number {
    const { positions, excessAbove } = this.arrange(sequence);
    const listed = Math.min(position, ListedRows.count(sequence));
    return listed * this.usualHeight() + excessAbove[countLeading(positions, (each) => each < listed)];
  }

  /** The height of the whole list. */
  listHeight(sequence: RowSequence): number {
    return this.offsetOf(sequence, ListedRows.count(sequence));
  }

  /**
   * The position of the row at `offset`, and 0 for an `offset` above the list. Past
   * the end it goes on counting in rows of the usual height, so a range that ends
   * below the last row already has the position of a row that is added there.
   */
  positionAt(sequence: RowSequence, offset: number): number {
    const { positions, excessAbove } = this.arrange(sequence);
    const usualHeight = this.usualHeight();
    const count = countLeading(positions, (each, index) => each * usualHeight + excessAbove[index] <= offset);
    // From here to the next row that differs, every row has the usual height.
    const start = count === 0 ? 0 : positions[count - 1] + 1;
    const startOffset = start * usualHeight + excessAbove[count];
    if (offset < startOffset) return Math.max(0, start - 1);
    return start + Math.floor((offset - startOffset) / usualHeight);
  }

  /**
   * Stores what the mounted rows measure. Returns `true` when that changes an
   * offset or a usual height. The first row ever stored gives the usual height of a
   * row, and the first details that were measured give, by their average, that of
   * details. A row whose details load is kept as loading and has no height of its
   * own: it counts as a row with the usual details.
   */
  store(measured: readonly MeasuredRow[]): boolean {
    const laidOut = measured.filter(({ rowHeight }) => rowHeight > 0);
    if (laidOut.length === 0) return false;

    const usualHeightBefore = this.usualHeight();
    const detailsHeightBefore = this.measuredDetailsHeight;
    this.measuredRowHeight ??= laidOut[0].rowHeight;
    this.measuredDetailsHeight ||= averageDetailsHeightOf(laidOut);
    const usualHeight = this.usualHeight();
    let hasChanged = usualHeight !== usualHeightBefore || this.measuredDetailsHeight !== detailsHeightBefore;

    for (const row of laidOut) {
      const height = this.heightOf(row);
      const rowBefore = this.differing.get(row.rowId);
      if (isSameHeight(height, rowBefore ? this.heightOf(rowBefore) : usualHeight, row.distance)) continue;
      if (isSameHeight(height, usualHeight, row.distance)) this.differing.delete(row.rowId);
      else this.differing.set(row.rowId, row);
      hasChanged = true;
    }
    if (hasChanged) this.arranged = null;
    else if (this.measuredDetailsHeight > 0 || !laidOut.some(isLoading)) this.areUsualHeightsMeasured = true;
    return hasChanged;
  }

  /**
   * Takes the `areDetailsExpandedByDefault` that the list's `LevelView` has now.
   * When it changed, as by Expand All, every height that was kept is dropped and
   * `true` is returned. Only the usual height of a row without its details stays,
   * because expanding does not change it.
   */
  setDetailsExpandedByDefault(areDetailsExpandedByDefault: boolean): boolean {
    if (areDetailsExpandedByDefault === this.areDetailsExpandedByDefault) return false;
    this.areDetailsExpandedByDefault = areDetailsExpandedByDefault;
    this.measuredDetailsHeight = 0;
    this.areUsualHeightsMeasured = false;
    this.differing.clear();
    this.arranged = null;
    return true;
  }

  private heightOf({ rowHeight, detailsHeight }: MeasuredRow): number {
    return rowHeight + (detailsHeight === "loading" ? this.measuredDetailsHeight : detailsHeight);
  }

  /** The rows that differ, in the order of `sequence`. Sorts them when `sequence` or a height is new. */
  private arrange(sequence: RowSequence): ArrangedRows {
    if (this.arranged?.sequence === sequence) return this.arranged;
    const usualHeight = this.usualHeight();
    const listed: { readonly position: number; readonly excess: number }[] = [];
    for (const row of this.differing.values()) {
      const position = ListedRows.positionOf(sequence, row.rowId);
      if (position >= 0) listed.push({ position, excess: this.heightOf(row) - usualHeight });
    }
    listed.sort((a, b) => a.position - b.position);

    const excessAbove = [0];
    for (const { excess } of listed) excessAbove.push(excessAbove[excessAbove.length - 1] + excess);
    this.arranged = { sequence, positions: listed.map(({ position }) => position), excessAbove };
    return this.arranged;
  }
}

/** The rows of `sequence` that differ from the usual height. */
type ArrangedRows = {
  readonly sequence: RowSequence;
  /** Ascending. */
  readonly positions: readonly number[];
  /** By how much the first `index` of `positions` are taller than usual rows, together. One entry longer than `positions`. */
  readonly excessAbove: readonly number[];
};

/** The height of a stock row, for before the first measuring and for a page without layout. */
const UNMEASURED_ROW_HEIGHT = 33;

/**
 * Whether two measurements are of one height. A browser gives the same height with
 * another rounding error at another place on the page, and without this every row of a
 * list with fractional heights could be kept as one that differs.
 *
 * The error grows with the `distance` at which a row was measured, because browsers keep
 * places as 32-bit numbers. The cursor's row stays mounted however far the user scrolls.
 * 2,000,000 px away its height of 33 px is read as 33 or 33.125, and in Firefox a scroll of
 * 0.125 px changes which. If that counted as another height, the scroll position would be
 * corrected by 0.125 px, the row would be read again, and so on without end.
 *
 * A place is rounded at most twice (Firefox also counts in sixtieths of a px), each time by
 * `distance` / 2 ** 24 at the most. A height is the difference of two places, and two heights
 * are compared, so rounding explains a difference of up to eight times that.
 */
function isSameHeight(a: number, b: number, distance: number): boolean {
  return Math.abs(a - b) < Math.max(0.1, distance / 2 ** 21);
}

/** The average over the rows whose details have a height, or 0 when none has. */
function averageDetailsHeightOf(measured: readonly MeasuredRow[]): number {
  let sum = 0;
  let count = 0;
  for (const { detailsHeight } of measured) {
    if (detailsHeight === "loading" || detailsHeight === 0) continue;
    sum += detailsHeight;
    count++;
  }
  return count === 0 ? 0 : sum / count;
}

/** How many of the first `values` satisfy `predicate`, by binary search: none after the first that does not may satisfy it. */
function countLeading(values: readonly number[], predicate: (value: number, index: number) => boolean): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (predicate(values[middle], middle)) low = middle + 1;
    else high = middle;
  }
  return low;
}

const isLoading = ({ detailsHeight }: MeasuredRow): boolean => detailsHeight === "loading";
