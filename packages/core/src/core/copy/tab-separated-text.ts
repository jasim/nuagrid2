// The tab-separated text that spreadsheets put on the clipboard and read from it.

import type { ColumnCopy, LevelRow } from "../shared";
import { cellValueToText } from "../values";

/**
 * Writes one line for each of `rows`, with one field for each of `columns`, whose
 * `getValue` gives the field's value. Every line ends with a line break, the last
 * one too, so that a last row with nothing in it is still a row when the text is
 * read. A field with a tab, a line break or a double quote is put in quotes.
 */
export function textOfCells(columns: readonly ColumnCopy[], rows: readonly LevelRow[]): string {
  const lineOf = (row: LevelRow, rowIndex: number) =>
    columns.map(({ getValue }) => quoteField(cellValueToText(getValue(row, rowIndex)))).join("\t");
  return rows.map((row, rowIndex) => `${lineOf(row, rowIndex)}\n`).join("");
}

/**
 * Reads tab-separated `text` into rows of fields. One line break at the end closes
 * the last row and starts no other, so text without it reads the same. A quote that
 * does not enclose its whole field is an ordinary character.
 */
export function rowsOfText(text: string): readonly (readonly string[])[] {
  const rows: string[][] = [];
  let row: string[] = [];
  for (const { index, 1: quoted, 2: plain, 3: end } of text.matchAll(FIELD)) {
    // After the end there is a field only where the text ended with a tab.
    if (index === text.length && row.length === 0) break;
    row.push(quoted === undefined ? plain : quoted.replace(/""/g, '"'));
    if (end === "\t") continue;
    rows.push(row);
    row = [];
  }
  return rows;
}

/** A field in quotes or as it is, and what ends it. */
const FIELD = /(?:"([^"]*(?:""[^"]*)*)"(?=[\t\r\n]|$)|([^\t\r\n]*))(\t|\r\n|\r|\n|$)/g;

function quoteField(field: string): string {
  return /[\t"\r\n]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field;
}
