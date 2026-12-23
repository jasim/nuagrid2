// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { pageRowCountAt } from "./rows-per-page";

/** A cell in a row 30px high, in a box that scrolls as `overflowY` says, `boxHeight` high with content `contentHeight` high. */
function cellInBox({
  overflowY,
  boxHeight,
  contentHeight,
}: {
  overflowY: string;
  boxHeight: number;
  contentHeight: number;
}): Element {
  const box = document.createElement("div");
  box.style.overflowY = overflowY;
  Object.defineProperties(box, { clientHeight: { value: boxHeight }, scrollHeight: { value: contentHeight } });
  box.innerHTML = '<div data-grid-part="row"><div data-grid-part="cell"></div></div>';
  box.querySelector('[data-grid-part="row"]')!.getBoundingClientRect = () => new DOMRect(0, 0, 200, 30);
  document.body.replaceChildren(box);
  return box.querySelector('[data-grid-part="cell"]')!;
}

describe("pageRowCountAt", () => {
  it("is how many whole rows fit in the box that scrolls them, and at least one", () => {
    expect(pageRowCountAt(cellInBox({ overflowY: "auto", boxHeight: 100, contentHeight: 900 }))).toBe(3);
    expect(pageRowCountAt(cellInBox({ overflowY: "auto", boxHeight: 20, contentHeight: 900 }))).toBe(1);
    expect(pageRowCountAt(null)).toBe(1);
  });

  it("is how many fit in the window when the box around the grid does not scroll up and down", () => {
    const inWindow = Math.floor(window.innerHeight / 30);
    expect(pageRowCountAt(cellInBox({ overflowY: "visible", boxHeight: 100, contentHeight: 900 }))).toBe(inWindow);
    // As a box that scrolls sideways alone computes to.
    expect(pageRowCountAt(cellInBox({ overflowY: "auto", boxHeight: 900, contentHeight: 900 }))).toBe(inWindow);
  });
});
