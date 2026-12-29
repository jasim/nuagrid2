import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ListedRows, type RowSequence } from "../../core/listed-rows";
import { LevelPath, RowId } from "../../core/shared";
import { RowHeights, type MeasuredRow } from "./row-heights";

const orders = LevelPath.root("orders");
const orderId = (index: number) => RowId.createForEntity(orders, `${index}`);

/** The orders `indexes`, listed in that order. */
function listOf(indexes: readonly number[]): RowSequence {
  const nodes = indexes.map((index) => ({ rowKey: `${index}`, levelName: "orders", values: {} }));
  const answered = ListedRows.replaceNodes(
    ListedRows.create(orders),
    { query: {}, page: { number: 1 } },
    { nodes },
    [],
    "every",
    null,
  );
  if (!answered.ok) throw answered.error;
  return ListedRows.sequence(answered.rows);
}

const range = (count: number) => Array.from({ length: count }, (_, index) => index);
const measuredRow = (index: number, rowHeight: number, detailsHeight: number | "loading" = 0): MeasuredRow => ({
  rowId: orderId(index),
  rowHeight,
  detailsHeight,
  distance: 0,
});

/** 2,000 orders that start collapsed. Order 12, at position 12, is expanded, and its lines are 310 px tall. */
function createOrdersWhereTwelveIsExpanded() {
  const heights = new RowHeights(false);
  heights.store([measuredRow(0, 33), measuredRow(12, 33, 310)]);
  return { heights, sequence: listOf(range(2000)) };
}

describe("RowHeights", () => {
  it("puts the rows below a taller one further down by what it is taller", () => {
    const { heights, sequence } = createOrdersWhereTwelveIsExpanded();
    expect(heights.offsetOf(sequence, 12)).toBe(396);
    expect(heights.offsetOf(sequence, 13)).toBe(739);
    expect(heights.offsetOf(sequence, 1000)).toBe(33_310);
    expect(heights.listHeight(sequence)).toBe(66_310);
    expect(heights.offsetOf(sequence, 2010)).toBe(66_310);
  });

  it("finds the row at an offset, and goes on counting past the end of the list", () => {
    const { heights, sequence } = createOrdersWhereTwelveIsExpanded();
    expect(heights.positionAt(sequence, -100)).toBe(0);
    expect(heights.positionAt(sequence, 395)).toBe(11);
    expect(heights.positionAt(sequence, 396)).toBe(12);
    expect(heights.positionAt(sequence, 700)).toBe(12);
    expect(heights.positionAt(sequence, 739)).toBe(13);
    expect(heights.positionAt(sequence, 66_309)).toBe(1999);
    expect(heights.positionAt(sequence, 66_310 + 33 * 3)).toBe(2003);
  });

  it("keeps a row's height through a sort, and leaves out a row that is no longer listed", () => {
    const { heights, sequence } = createOrdersWhereTwelveIsExpanded();
    expect(heights.offsetOf(sequence, 13)).toBe(739);
    const sorted = listOf(range(2000).reverse());
    expect(heights.offsetOf(sorted, 1987)).toBe(1987 * 33);
    expect(heights.offsetOf(sorted, 1988)).toBe(1988 * 33 + 310);
    expect(heights.listHeight(listOf([1, 2, 3]))).toBe(99);
  });

  it("takes a row to be 33 px before anything is measured, and where the page has no layout", () => {
    const heights = new RowHeights(false);
    const sequence = listOf(range(10));
    expect(heights.listHeight(sequence)).toBe(330);
    expect(heights.store([measuredRow(0, 0), measuredRow(1, 0)])).toBe(false);
    expect(heights.listHeight(sequence)).toBe(330);
    expect(heights.listHeight(listOf([]))).toBe(0);
  });

  it("takes a row that was not seen to be as tall as a row and its details, where rows start expanded", () => {
    const heights = new RowHeights(true);
    // The lines of the first two orders have come, and those of the third have not.
    heights.store([measuredRow(0, 40, 200), measuredRow(1, 40, 300), measuredRow(2, 40, "loading")]);
    expect(heights.usualHeight()).toBe(290);
    expect(heights.usualDetailsHeight()).toBe(250);

    const sequence = listOf(range(100));
    expect(heights.offsetOf(sequence, 2)).toBe(580);
    expect(heights.offsetOf(sequence, 3)).toBe(870);
    expect(heights.listHeight(sequence)).toBe(29_000);
    // The usual height stays when other details are measured.
    heights.store([measuredRow(2, 40, 1000)]);
    expect(heights.usualHeight()).toBe(290);
    expect(heights.listHeight(sequence)).toBe(29_750);
  });

  it("takes a row that was expanded to have the usual details until its own arrive", () => {
    const { heights, sequence } = createOrdersWhereTwelveIsExpanded();
    expect(heights.store([measuredRow(20, 33, "loading")])).toBe(true);
    expect(heights.offsetOf(sequence, 21) - heights.offsetOf(sequence, 20)).toBe(343);
    expect(heights.store([measuredRow(20, 33, 100)])).toBe(true);
    expect(heights.offsetOf(sequence, 21) - heights.offsetOf(sequence, 20)).toBe(133);
  });

  it("says whether a height changed, and forgets a row that has the usual height again", () => {
    const { heights, sequence } = createOrdersWhereTwelveIsExpanded();
    expect(heights.store([measuredRow(0, 33), measuredRow(12, 33, 310)])).toBe(false);
    // Another rounding of the same height.
    expect(heights.store([measuredRow(1, 33.0001), measuredRow(12, 32.9999, 310)])).toBe(false);
    expect(heights.store([measuredRow(12, 33)])).toBe(true);
    expect(heights.listHeight(sequence)).toBe(66_000);
  });

  it("says that a usual height changed, and places the rows by it", () => {
    const heights = new RowHeights(false);
    const sequence = listOf(range(100));
    expect(heights.listHeight(sequence)).toBe(3300);
    expect(heights.store([measuredRow(0, 40)])).toBe(true);
    expect(heights.listHeight(sequence)).toBe(4000);

    // A row that is itself taller, and whose details are the first to be measured.
    expect(heights.store([measuredRow(12, 50, "loading")])).toBe(true);
    expect(heights.offsetOf(sequence, 13)).toBe(530);
    expect(heights.store([measuredRow(12, 50, 310)])).toBe(true);
    expect(heights.offsetOf(sequence, 13)).toBe(840);
  });

  it("drops the heights when rows start expanded or collapsed instead, but for that of a row itself", () => {
    const heights = new RowHeights(false);
    const sequence = listOf(range(100));
    heights.store([measuredRow(0, 40), measuredRow(12, 40, 310)]);
    expect(heights.setDetailsExpandedByDefault(false)).toBe(false);
    expect(heights.listHeight(sequence)).toBe(4310);

    expect(heights.setDetailsExpandedByDefault(true)).toBe(true);
    expect(heights.listHeight(sequence)).toBe(4000);
    heights.store([measuredRow(0, 40, 100)]);
    expect(heights.listHeight(sequence)).toBe(14_000);

    heights.setDetailsExpandedByDefault(false);
    expect(heights.listHeight(sequence)).toBe(4000);
  });

  it("is measured once a second measuring agrees, and the details of a row are among it", () => {
    const heights = new RowHeights(true);
    heights.store([measuredRow(0, 40, "loading")]);
    heights.store([measuredRow(0, 40, "loading")]);
    expect(heights.isMeasured()).toBe(false);

    heights.store([measuredRow(0, 40, 200)]);
    expect(heights.isMeasured()).toBe(false);
    heights.store([measuredRow(0, 40, 200)]);
    expect(heights.isMeasured()).toBe(true);

    heights.setDetailsExpandedByDefault(false);
    expect(heights.isMeasured()).toBe(false);
  });

  it("agrees with a sum over every row, for any heights, in any order of the rows", () => {
    const COUNT = 30;
    // Whole numbers, so that every sum is exact.
    const rowHeight = fc.integer({ min: 20, max: 60 });
    const someDetails = fc.integer({ min: 10, max: 400 });
    const measured = fc.record({
      index: fc.nat({ max: COUNT - 1 }),
      rowHeight,
      detailsHeight: fc.oneof(fc.constant(0), fc.constant("loading" as const), someDetails),
    });
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.tuple(rowHeight, someDetails),
        fc.array(fc.array(measured, { maxLength: 8 }), { maxLength: 6 }),
        fc.shuffledSubarray(range(COUNT)),
        (areDetailsExpandedByDefault, [firstRowHeight, firstDetailsHeight], reports, indexes) => {
          const heights = new RowHeights(areDetailsExpandedByDefault);
          const usualHeight = firstRowHeight + (areDetailsExpandedByDefault ? firstDetailsHeight : 0);
          heights.store([measuredRow(0, firstRowHeight, firstDetailsHeight)]);
          const heightByIndex = new Map([[0, firstRowHeight + firstDetailsHeight]]);
          const sequence = listOf(indexes);

          for (const report of [[], ...reports]) {
            heights.store(report.map((each) => measuredRow(each.index, each.rowHeight, each.detailsHeight)));
            for (const { index, rowHeight, detailsHeight } of report)
              heightByIndex.set(index, rowHeight + (detailsHeight === "loading" ? firstDetailsHeight : detailsHeight));

            let offset = 0;
            indexes.forEach((index, position) => {
              const height = heightByIndex.get(index) ?? usualHeight;
              expect(heights.offsetOf(sequence, position)).toBe(offset);
              expect(heights.positionAt(sequence, offset)).toBe(position);
              expect(heights.positionAt(sequence, offset + height - 1)).toBe(position);
              offset += height;
            });
            expect(heights.listHeight(sequence)).toBe(offset);
          }
        },
      ),
      // The same cases in each run, as `pnpm test` is to give the same result each time.
      { seed: 14, numRuns: 200 },
    );
  });
});
