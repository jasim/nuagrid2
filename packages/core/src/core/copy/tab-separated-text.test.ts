import { describe, expect, it } from "vitest";
import { createLevelRow, LevelPath, RowId } from "../shared";
import { rowsOfText, textOfCells } from "./index";

const path = LevelPath.root("orders");
/** The text of rows with these values, in the columns `a` and `b`. */
const textOfRows = (rows: readonly (readonly [unknown, unknown])[]) =>
  textOfCells(
    [{ getValue: (row) => row.values.a }, { getValue: (row) => row.values.b }],
    rows.map(([a, b], index) => {
      const rowKey = String(index);
      return createLevelRow(RowId.createForEntity(path, rowKey), { rowKey, levelName: "orders", values: { a, b } });
    }),
  );

describe("the text of copied cells", () => {
  it("has a line for each row and a tab between fields, with plain numbers for a spreadsheet to read", () => {
    expect(
      textOfRows([
        ["Northwind", 1250.5],
        [true, null],
      ]),
    ).toBe("Northwind\t1250.5\ntrue\t\n");
  });

  it("reads back as it was written, with tabs, quotes and line breaks in a field and an empty last row", () => {
    const rows = [
      ["a\tb", 'said "no"'],
      ["two\nlines", '"'],
      ["two\r\nlines", " x "],
      ["", ""],
    ] as const;
    expect(rowsOfText(textOfRows(rows))).toEqual(rows);
  });
});

describe("reading text of another program", () => {
  it.each<[string, string, readonly (readonly string[])[]]>([
    [
      "lines that end as on Windows",
      "a\tb\r\n1\t2\r\n",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    ["a last line without a line break", "a\nb", [["a"], ["b"]]],
    ["an empty last field without a line break", "a\t", [["a", ""]]],
    ["an empty line between two others", "a\n\nb\n", [["a"], [""], ["b"]]],
    ["a quote that does not enclose the field", '5" pipe\t"6" pipe\n', [['5" pipe', '"6" pipe']]],
    ["no text", "", []],
  ])("takes %s", (_, text, rows) => {
    expect(rowsOfText(text)).toEqual(rows);
  });
});
