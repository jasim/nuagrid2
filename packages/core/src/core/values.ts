// How a cell value reads as a number and as a calendar date: the one
// definition for the column presets (formatting, sorting, parsing, grouping,
// rendering, summaries) and for an in-memory level's filter. No React.

import { Temporal } from "@js-temporal/polyfill";

/**
 * The finite number a cell value holds, or `null` when it holds none: `null`,
 * `undefined`, `""` and text that is not a finite number read as none.
 */
export function finiteNumericValue(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The shape of a canonical date: `YYYY-MM-DD`. */
export const PLAIN_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The calendar date `text` names, or `null` when it is not a canonical date
 * that exists: `YYYY-MM-DD`, with `2024-02-30` refused.
 */
export function parsePlainDate(text: string): Temporal.PlainDate | null {
  if (!PLAIN_DATE_SHAPE.test(text)) return null;
  try {
    return Temporal.PlainDate.from(text, { overflow: "reject" });
  } catch {
    return null;
  }
}
