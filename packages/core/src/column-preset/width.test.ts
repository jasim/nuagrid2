import { describe, expect, it } from "vitest";
import type { ColumnSchema } from "../react/schema";
import { column, number, select, text } from "./columns";
import { levelWidthLimits, templateColumns } from "./width";

const sku = text({ id: "sku", name: "SKU", width: { minimum: 100, maximum: 150 } });
const quantity = text({ id: "quantity", name: "Quantity", width: { minimum: 60, ideal: 90 } });
const note = text({ id: "note", name: "Note", width: { minimum: 200 } });

describe("the widths of a level's columns", () => {
  it("are capped or fill the space left, and a level with a column that fills has no maximum", () => {
    expect(templateColumns([sku, note, quantity])).toBe("minmax(100px, 150px) minmax(200px, 1fr) minmax(60px, 90px)");
    expect(levelWidthLimits([sku, note, quantity])).toEqual({ minimumWidth: 360, maximumWidth: "none" });
  });

  it("have a maximum, the sum of the ceilings, when every column has one", () => {
    expect(levelWidthLimits([sku, quantity])).toEqual({ minimumWidth: 160, maximumWidth: 240 });
  });

  it("never depend on the text in the cells, whatever the kind of a column nobody gave a width", () => {
    const kinds = ["identifier", "text", "number", "date", "timestamp", "boolean", "select", "foreignKey", "rating"];
    const unsized: ColumnSchema[] = kinds.map((kind) => column({ id: kind, name: kind, kind }));
    for (const track of templateColumns(unsized).split(/ (?=minmax)/)) {
      expect(track).toMatch(/^minmax\([1-9]\d*px, (\d+px|1fr)\)$/);
    }
  });

  it("treat a column without a preset as a text column without a width", () => {
    const plain: ColumnSchema = { id: "plain", name: "Plain", renderCell: () => null };
    const unsizedText = text({ id: "text", name: "Text" });
    expect(templateColumns([plain])).toBe(templateColumns([unsizedText]));
    expect(levelWidthLimits([plain])).toEqual(levelWidthLimits([unsizedText]));
  });

  it("are the user's own for a column that was resized, also for one that would fill", () => {
    const draggedWidths = { sku: 300, note: 250 };
    expect(templateColumns([sku, note, quantity], draggedWidths)).toBe("300px 250px minmax(60px, 90px)");
    expect(levelWidthLimits([sku, note, quantity], draggedWidths)).toEqual({ minimumWidth: 610, maximumWidth: 640 });
  });

  it("rise with an app's minimum for a named width, which lifts a ceiling below it", () => {
    const columns = [number({ id: "total", name: "Total" }), select({ id: "status", name: "Status", options: [] })];
    const minimumWidths = { numeric: 130, select: 120 };
    expect(templateColumns(columns, undefined, minimumWidths)).toBe("130px minmax(120px, 160px)");
    expect(levelWidthLimits(columns, undefined, minimumWidths)).toEqual({ minimumWidth: 250, maximumWidth: 290 });
  });

  it("keep a `minimum` of 0, and use a `minimum` above its `maximum` for both", () => {
    const collapsible = text({ id: "collapsible", name: "Collapsible", width: { minimum: 0, maximum: 80 } });
    const inverted = text({ id: "inverted", name: "Inverted", width: { minimum: 140, maximum: 100 } });
    expect(templateColumns([collapsible, inverted])).toBe("minmax(0px, 80px) 140px");
    expect(levelWidthLimits([collapsible, inverted])).toEqual({ minimumWidth: 140, maximumWidth: 220 });
  });
});
