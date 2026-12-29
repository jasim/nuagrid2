import { describe, expect, it } from "vitest";
import {
  cursorRowAheadByBeside,
  listAheadByAfterMove,
  listAheadByAtOffset,
  listAheadByAtPlace,
  type ListHeights,
} from "./tall-list";

/** 1,000,000 rows of 33 px, drawn 6,000,000 px tall. */
const tall: ListHeights = { listHeight: 33_000_000, drawnHeight: 6_000_000 };
/** What the box shows when it is dragged to `place`. */
const offsetAt = (place: number) => place + listAheadByAtPlace(tall, place);

describe("a list that is drawn shorter than it is", () => {
  it("shows its middle at half of the box, and its first and last rows at the ends", () => {
    expect(offsetAt(3_000_000)).toBe(16_500_000);
    expect(offsetAt(400)).toBe(400);
    expect(offsetAt(5_999_600)).toBe(32_999_600);
  });

  it("goes down all along the box, passing over no part of the list", () => {
    let before = offsetAt(0);
    for (let place = 7500; place <= 6_000_000; place += 7500) {
      const offset = offsetAt(place);
      expect(offset).toBeGreaterThan(before);
      expect(offset - before).toBeLessThan(45_000);
      before = offset;
    }
  });

  it("is as far ahead by an offset as by the place that it leads to", () => {
    for (let offset = 0; offset <= 33_000_000; offset += 330_000) {
      const place = offset - listAheadByAtOffset(tall, offset);
      expect(place).toBeGreaterThanOrEqual(0);
      expect(place).toBeLessThanOrEqual(6_000_000);
      expect(offsetAt(place)).toBeCloseTo(offset, 4);
    }
  });

  it("stays as far ahead as it is after a small move, in the middle and near both ends", () => {
    for (const place of [400, 90_000, 115_000, 3_000_000, 5_885_000, 5_910_000, 5_999_600]) {
      const listAheadBy = listAheadByAtPlace(tall, place);
      for (const step of [-100, 100]) {
        expect(listAheadByAfterMove(tall, place + step + listAheadBy, listAheadBy)).toBe(listAheadBy);
      }
    }
  });

  it("is at its own end wherever the box is near one, however far the user came by small moves", () => {
    // From the middle the user turned the wheel until the box is near its start, and near its end.
    const [middle, difference] = [13_500_000, 27_000_000];
    for (const place of [90_000, 5_910_000]) {
      const offset = place + middle;
      const listAheadBy = listAheadByAfterMove(tall, offset, middle);
      expect(listAheadBy).not.toBe(middle);
      const newPlace = offset - listAheadBy;
      expect(newPlace).toBeGreaterThan(100_000);
      expect(newPlace).toBeLessThan(5_900_000);
    }
    expect(listAheadByAfterMove(tall, 50_000, 13)).toBe(0);
    expect(listAheadByAfterMove(tall, 32_950_000, difference - 13)).toBe(difference);
  });
});

describe("a list that a browser can draw", () => {
  it("is 0 ahead wherever the box is and however it moved", () => {
    const list: ListHeights = { listHeight: 5_999_999, drawnHeight: 5_999_999 };
    for (const place of [-300, 0, 3_000_000, 5_999_999, 7_000_000]) {
      expect(listAheadByAtPlace(list, place)).toBe(0);
      expect(listAheadByAtOffset(list, place)).toBe(0);
      expect(listAheadByAfterMove(list, place, 0)).toBe(0);
    }
    expect(listAheadByAtPlace({ listHeight: 0, drawnHeight: 0 }, 0)).toBe(0);
  });
});

describe("the cursor's row outside the mounted rows", () => {
  const mounted = { top: 16_500_000, bottom: 16_501_000 };
  const placeOf = (top: number, height = 33) =>
    top - cursorRowAheadByBeside(tall, 13_500_000, { top, bottom: top + height }, mounted);

  it("is at its place where the list as drawn has it, and else at the top or the end of that", () => {
    expect(placeOf(16_000_000)).toBe(2_500_000);
    expect(placeOf(17_000_000)).toBe(3_500_000);
    expect(placeOf(0)).toBe(0);
    expect(placeOf(32_999_967)).toBe(6_000_000 - 33);
  });

  it("does not cover the mounted rows when it is taller than the room beside them", () => {
    expect(placeOf(12_000_000, 4_500_000)).toBe(3_000_000 - 4_500_000);
    expect(placeOf(16_501_000, 4_500_000)).toBe(3_001_000);
  });
});
