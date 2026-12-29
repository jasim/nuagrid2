import { describe, expect, it } from "vitest";
import { ListedRows, type RowSequence } from "../../core/listed-rows";
import { LevelPath } from "../../core/shared";
import { RowHeights } from "./row-heights";
import { positionToHold, rangeToMount } from "./row-viewport";

function createSequence(count: number): RowSequence {
  const path = LevelPath.root("orders");
  const nodes = Array.from({ length: count }, (_, index) => ({ rowKey: `${index}`, levelName: "orders", values: {} }));
  const answered = ListedRows.replaceNodes(
    ListedRows.create(path),
    { query: {}, page: { number: 1 } },
    { nodes },
    [],
    "every",
    null,
  );
  if (!answered.ok) throw answered.error;
  return ListedRows.sequence(answered.rows);
}

/** 1,000 orders of 33 px. */
const heights = new RowHeights(false);
const orders = createSequence(1000);
/** The view of 330 px whose top is at the order at `position`. */
const viewAt = (position: number) => ({ top: position * 33, bottom: position * 33 + 329 });

describe("rangeToMount", () => {
  it("has the rows in view and ten more on each side", () => {
    expect(rangeToMount(heights, orders, viewAt(500), null)).toEqual({ from: 490, to: 520 });
  });

  it("stays the same object while five more rows are mounted on each side, and is another once they are not", () => {
    const mounted = { from: 490, to: 520 };
    expect(rangeToMount(heights, orders, viewAt(505), mounted)).toBe(mounted);
    expect(rangeToMount(heights, orders, viewAt(495), mounted)).toBe(mounted);
    expect(rangeToMount(heights, orders, viewAt(506), mounted)).toEqual({ from: 496, to: 526 });
    expect(rangeToMount(heights, orders, viewAt(494), mounted)).toEqual({ from: 484, to: 514 });
  });

  it("stays the same object at both ends of the list, where no more rows can be mounted", () => {
    const [first, last] = [
      { from: 0, to: 15 },
      { from: 985, to: 1000 },
    ];
    expect(rangeToMount(heights, orders, viewAt(0), first)).toBe(first);
    expect(rangeToMount(heights, orders, viewAt(990), last)).toBe(last);
  });

  it("needs no more than the rows in view once the mounted rows were measured, so that renders come to an end", () => {
    const mounted = { from: 500, to: 510 };
    expect(rangeToMount(heights, orders, viewAt(500), mounted, true)).toBe(mounted);
    expect(rangeToMount(heights, orders, viewAt(500), mounted)).not.toBe(mounted);
  });

  it("goes on past the end of a list that ends in view", () => {
    expect(rangeToMount(heights, createSequence(5), viewAt(0), null)).toEqual({ from: 0, to: 20 });
    expect(rangeToMount(heights, createSequence(0), viewAt(0), null)).toEqual({ from: 0, to: 20 });
  });

  it("is the first row of a list that is far out of view, and is empty once that list is measured", () => {
    expect(rangeToMount(heights, orders, viewAt(1100), { from: 990, to: 1020 })).toEqual({ from: 0, to: 1 });
    expect(rangeToMount(heights, orders, viewAt(-100), null)).toEqual({ from: 0, to: 1 });

    const measured = new RowHeights(false);
    const rowId = ListedRows.referencesBetween(orders, 0, 1)[0].id;
    for (let time = 0; time < 2; time++) measured.store([{ rowId, rowHeight: 33, detailsHeight: 0, distance: 0 }]);
    expect(rangeToMount(measured, orders, viewAt(1100), { from: 0, to: 1 })).toEqual({ from: 0, to: 0 });
  });

  it("grows by rows without details where the mounted rows turned out not to fill the view", () => {
    const expanded = new RowHeights(true);
    const [tall, ...short] = ListedRows.referencesBetween(orders, 500, 503).map(({ id }) => id);
    expanded.store([
      { rowId: tall, rowHeight: 33, detailsHeight: 1000, distance: 0 },
      ...short.map((rowId) => ({ rowId, rowHeight: 33, detailsHeight: 0, distance: 0 })),
    ]);
    const top = expanded.offsetOf(orders, 501);
    const view = { top, bottom: top + 330 };
    const mounted = { from: 500, to: 503 };
    // Two rows of 33 px are there. 264 px are missing, and 330 px more are mounted beyond the view.
    expect(rangeToMount(expanded, orders, view, mounted, true)).toEqual({ from: 500, to: 503 + 18 });
  });
});

describe("positionToHold", () => {
  it("is the first row in view that was mounted before", () => {
    expect(positionToHold(heights, orders, viewAt(495), { from: 500, to: 510 })).toBe(500);
    expect(positionToHold(heights, orders, viewAt(505), { from: 500, to: 510 })).toBe(505);
  });

  it("is the first row in view after a jump, and the end of a list that ends in view", () => {
    expect(positionToHold(heights, orders, viewAt(20), { from: 500, to: 510 })).toBe(20);
    expect(positionToHold(heights, orders, viewAt(995), { from: 500, to: 510 })).toBe(1000);
  });

  it("is none in a list that starts below the top of the view, or is out of view", () => {
    expect(positionToHold(heights, orders, viewAt(-5), { from: 500, to: 510 })).toBeNull();
    expect(positionToHold(heights, orders, viewAt(1000), { from: 500, to: 510 })).toBeNull();
  });

  it("is none in a list that has mounted no rows yet", () => {
    expect(positionToHold(heights, orders, viewAt(20), null)).toBeNull();
    expect(positionToHold(heights, orders, viewAt(995), null)).toBeNull();
  });
});
