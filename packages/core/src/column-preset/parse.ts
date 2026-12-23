/**
 * Generic commit-time parsers for grid column presets.
 *
 * This package knows editor text grammar, not an app's table metadata or API
 * presence rules. An app's schema-backed table UI can compose the reusable
 * numeric grammar into its own value decoding. A parser returns a
 * `ParseResult`: `{ ok: false }` for text that is not a value of its column.
 */

import type { ParseResult } from "../react/schema";
import { parseTimestampText, type TimeZone } from "./temporal";
import { parsePlainDate } from "../core/values";

export function parseText(text: string): ParseResult {
  return { ok: true, value: text };
}

/**
 * Empty text, after trimming, clears the cell: `{ ok: true, value: null }`.
 * The `null` is a candidate: the schema-aware caller decides whether clearing
 * means omit, reject, or persist null. Other text is trimmed and read by the
 * column's own grammar. Every preset parser but `parseText` goes through
 * this; a text column stores `""`.
 */
export function parseNonEmpty<Result extends ParseResult>(
  text: string,
  parse: (trimmed: string) => Result,
): Result | { ok: true; value: null } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  return parse(trimmed);
}

export type NumberParseResult = { ok: true; value: number | null } | { ok: false };

/**
 * Decode the text accepted by the column preset's numeric editors.
 *
 * Commas are editor syntax. Invalid text has no replacement value and remains
 * available to the editor.
 */
export function parseNumber(text: string): NumberParseResult {
  return parseNonEmpty(text, (trimmed): NumberParseResult => {
    const parsed = Number(trimmed.replace(/,/g, ""));
    return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
  });
}

/** Reads a share written in percent, `40` or `40%`, as the fraction a percentage column stores, 0.4. */
export function parsePercentage(text: string): NumberParseResult {
  return parseNonEmpty(text, (trimmed): NumberParseResult => {
    const percent = parseNumber(trimmed.replace(/%$/, ""));
    return percent.ok && percent.value !== null ? { ok: true, value: percent.value / 100 } : { ok: false };
  });
}

// Yes and no words, ignoring case. Other text is not a boolean.
export function parseBoolean(text: string): ParseResult {
  return parseNonEmpty(text, (trimmed) => {
    const word = trimmed.toLowerCase();
    if (["true", "1", "yes", "y", "on"].includes(word)) {
      return { ok: true, value: true };
    }
    if (["false", "0", "no", "n", "off"].includes(word)) {
      return { ok: true, value: false };
    }
    return { ok: false };
  });
}

// A date column takes a calendar date that exists, `2026-08-23`.
export function parseDate(text: string): ParseResult {
  return parseNonEmpty(text, (trimmed) => {
    const date = parsePlainDate(trimmed);
    return date === null ? { ok: false } : { ok: true, value: date.toString() };
  });
}

// A timestamp column takes an instant, `2026-08-23T11:08:00Z` or with an
// offset, and a wall-clock date-time, `2026-08-23 16:38`, on `zone`.
export function parseTimestamp(text: string, zone: TimeZone): ParseResult {
  return parseNonEmpty(text, (trimmed) => {
    const moment = parseTimestampText(trimmed, zone);
    return moment === null ? { ok: false } : { ok: true, value: moment };
  });
}
