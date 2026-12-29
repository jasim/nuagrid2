// The tab-separated text that spreadsheets put on the clipboard and read from it.

import type { ColumnCopy, LevelRow } from "../shared";

/**
 * Writes one line for each of `rows`, with one field for each of `columns`, whose
 * `getValue` gives the field's value. Every line ends with a line break, the last
 * one too, so that a last row with nothing in it is still a row when the text is
 * read. A field with a tab, a line break or a double quote is put in quotes.
 */
export function textOfCells(columns: readonly ColumnCopy[], rows: readonly LevelRow[]): string {
  throw new Error("textOfCells is not built yet");
}

/** Reads tab-separated `text` into rows of fields. */
export function rowsOfText(text: string): readonly (readonly string[])[] {
  throw new Error("rowsOfText is not built yet");
}
