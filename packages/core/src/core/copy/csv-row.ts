// Formats cell values into a single RFC 4180 CSV line for clipboard copy and
// CSV export.

import { cellValueToText } from "../values";

/** Wraps `value` in double quotes (doubling inner quotes) when it contains `,`, `"`, `\r`, or `\n`. */
export function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Converts each cell value via `cellValueToText`, escapes it with `csvEscape`, and joins the fields with commas. */
export function csvRow(values: readonly unknown[]): string {
  return values.map((value) => csvEscape(cellValueToText(value))).join(",");
}
