/**
 * Turns cell values into one line of comma-separated text, the format the
 * grid copies with headers or as CSV. A field that holds a comma, a double
 * quote or a line break is wrapped in double quotes, with inner quotes
 * doubled.
 */

import { cellValueToText } from "../values";

export function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function csvRow(values: readonly unknown[]): string {
  return values.map((value) => csvEscape(cellValueToText(value))).join(",");
}
