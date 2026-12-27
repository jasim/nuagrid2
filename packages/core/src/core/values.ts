// Shared framework-agnostic cell value conversions (text, finite numbers, and
// ISO calendar dates) used by column presets, CSV copy, and filter helpers.

import { Temporal } from "@js-temporal/polyfill";

/** Converts a cell value to plain text: `""` for `null`/`undefined`, ISO 8601 for `Date`, `"true"`/`"false"` for booleans, and `String(value)` otherwise. */
export function cellValueToText(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** Extracts a finite number from a cell value, returning `null` for `null`, `undefined`, `""`, `NaN`, or non-finite values. */
export function finiteNumericValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Regex matching canonical ISO calendar date strings (`YYYY-MM-DD`). */
export const PLAIN_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** Parses a strict `YYYY-MM-DD` string into a `Temporal.PlainDate`, returning `null` if the format or calendar date is invalid (for example `"2024-02-30"`). */
export function parsePlainDate(text: string): Temporal.PlainDate | null {
  if (!PLAIN_DATE_SHAPE.test(text)) return null;
  try {
    return Temporal.PlainDate.from(text, { overflow: "reject" });
  } catch {
    return null;
  }
}
