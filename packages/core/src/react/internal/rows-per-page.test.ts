// @vitest-environment happy-dom
// In a grid that has every row mounted. `rows-in-view.test.tsx` presses the keys in one that has not.
import { afterEach, describe, expect, it } from "vitest";
import { layOutPage, type PageLayout } from "../../../testing/page-layout";
import { pageRowCountAt } from "./rows-per-page";

let page: PageLayout;
afterEach(() => {
  page.remove();
  document.body.replaceChildren();
});

/** Rows of 30 px, or as tall as given, named by their place from 0. A list among them is the lines of the order before it, under a heading of 50 px. */
type Rows = readonly (number | readonly number[] | "summary")[];

function drawGrid(rows: Rows, windowHeight: number, boxStyle = "") {
  let count = 0;
  const draw = (each: Rows): string =>
    each
      .map((row) =>
        typeof row === "object"
          ? `<div data-grid-part="details-level"><div data-grid-depth="1"><div data-grid-part="header"><div data-grid-part="level-label-row"></div><div data-grid-part="header-row"></div></div><div data-grid-part="body">${draw(row)}</div></div></div>`
          : `<div data-grid-part="row" data-row="${count++}" data-height="${row === "summary" ? 30 : row}" data-row-kind="${row === "summary" ? row : "record"}"><div data-grid-part="cell"></div></div>`,
      )
      .join("");
  document.body.innerHTML = `<div style="${boxStyle}"><div data-grid-path data-grid-depth="0"><div data-grid-part="header"><div data-grid-part="header-row"></div></div><div data-grid-part="body">${draw(rows)}</div></div></div>`;
  page = layOutPage({ windowHeight, rowHeightOf: (row) => Number(row.getAttribute("data-height")) });
  return (row: number) => document.querySelector(`[data-row="${row}"] > [data-grid-part="cell"]`);
}
const flat = Array.from({ length: 40 }, () => 30);

describe("pageRowCountAt", () => {
  it("is how many rows fit whole under the header, and not one that is half in the window", () => {
    // The window of 145 px has a header of 30 px, so 115 px are left for rows.
    const cellOf = drawGrid(flat, 145);
    expect(pageRowCountAt(cellOf(10), "down", null)).toBe(3);
    expect(pageRowCountAt(cellOf(10), "up", null)).toBe(3);
  });

  it("counts the lines of an order, and the height of their heading", () => {
    // From order 1: order 2, a heading of 50 px, lines 3 to 5, and order 6.
    const cellOf = drawGrid([30, 30, 30, [30, 30, 30], 30, 30], 30 + 200);
    expect(pageRowCountAt(cellOf(1), "down", null)).toBe(5);
    expect(pageRowCountAt(cellOf(7), "up", null)).toBe(5);
    // From the last line on: orders 6 and 7. From it up: the lines above it, their heading, and orders 2 to 0.
    expect(pageRowCountAt(cellOf(5), "down", null)).toBe(2);
    expect(pageRowCountAt(cellOf(5), "up", null)).toBe(5);
  });

  it("does not count a total when the cursor is on whole rows, which passes it", () => {
    const cellOf = drawGrid([30, "summary", 30, 30, 30], 30 + 90);
    expect(pageRowCountAt(cellOf(0), "down", null)).toBe(3);
    expect(pageRowCountAt(cellOf(0)!.parentElement, "down", null)).toBe(2);
  });

  it("is at least one: beside a row taller than the window, at the end of the grid, and without a cursor", () => {
    const cellOf = drawGrid([30, 500, 30], 145);
    expect(pageRowCountAt(cellOf(0), "down", null)).toBe(1);
    expect(pageRowCountAt(cellOf(2), "down", null)).toBe(1);
    expect(pageRowCountAt(null, "down", null)).toBe(1);
  });

  it("takes the box that cuts the grid off as the window, where that is lower", () => {
    const cellOf = drawGrid(flat, 1000, "overflow-y: auto");
    const box = document.body.firstElementChild!;
    box.getBoundingClientRect = () => new DOMRect(0, 100, 1000, 145);
    expect(pageRowCountAt(cellOf(10), "down", null)).toBe(3);
  });
});
