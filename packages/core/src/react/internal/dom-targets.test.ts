// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { LevelPath, RowId } from "../../core/shared";
import { findGridRowElement, gridRowIdentityAttributes } from "./dom-targets";

// A row key is the host's, and may hold anything but be empty. The grid must
// find the element of any row it drew, whatever its key holds.

const orders = LevelPath.root("orders");

function rowElement(rowId: RowId): HTMLElement {
  const element = document.createElement("div");
  // As React sets them: through the DOM, not as markup.
  for (const [name, value] of Object.entries(gridRowIdentityAttributes(rowId)))
    element.setAttribute(name, String(value));
  return element;
}

describe("findGridRowElement", () => {
  it("finds a row whose key holds characters that CSS or HTML would rewrite", () => {
    const keys = ["plain", 'quote"d', "back\\slash", "nul\0", "lone\ud800", "cr\r", "divider\u001f", "\u001f"];
    const container = document.createElement("div");
    const elements = keys.map((key) => rowElement(RowId.createForEntity(orders, key)));
    container.append(...elements);

    keys.forEach((key, i) => {
      expect(findGridRowElement(container, RowId.createForEntity(orders, key))).toBe(elements[i]);
    });
  });

  it("finds no row for an id that was not drawn", () => {
    const container = document.createElement("div");
    container.append(rowElement(RowId.createForEntity(orders, "1")));

    expect(findGridRowElement(container, RowId.createForEntity(orders, "2"))).toBeNull();
    expect(findGridRowElement(container, RowId.create(orders, "summary", "1"))).toBeNull();
  });
});
