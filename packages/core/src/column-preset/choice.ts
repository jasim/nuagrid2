/**
 * The text of the choice columns: select, lookup and foreign key. `format`
 * and `parse` here are the column's value codec, so the cell, copy and paste
 * all read a choice through them.
 *
 * A choice's text is its label; a value with no label is written by the
 * column's own format. Pasted text is matched to a choice by its label
 * first, then by its stored value written as text, which is what other apps
 * and older copies hold. Text that names no choice is not a value of the
 * column: the parser returns `{ ok: false }` and the paste leaves the cell
 * unchanged. Empty text clears the cell, as `parseNonEmpty` does for every
 * preset parser. A lookup's choices are the host's to find, so its pasted text
 * is read by a search and not by the codec's `parse`.
 */

import type { CellTextContext, ParseResult } from "../react/schema";
import { cellValueToText } from "../core/values";
import { parseNonEmpty } from "./parse";
import { LOOKUP_SEARCH_LIMIT } from "../lookup";
import { lookupSourceForRow, type LookupPreset, type SelectPreset } from "./preset";

const NO_MATCH: ParseResult = { ok: false };

export function createSelectChoiceFormatter(
  preset: SelectPreset,
  format: (value: unknown) => string,
): (value: unknown) => string {
  return (value) => preset.select.options.find((option) => Object.is(option.value, value))?.label ?? format(value);
}

/**
 * A lookup label is read from the column's value lookup cache, so the text of
 * a value changes from the column's own format to the label once its entry
 * loads. Copy loads the entries it writes first.
 */
export function createLookupChoiceFormatter(
  preset: LookupPreset,
  format: (value: unknown) => string,
): (value: unknown) => string {
  return (value) => preset.lookup.valueLookup.getEntryForValue(value)?.label ?? format(value);
}

/**
 * Copy writes a select value as its option's label, so every label must read
 * back to its option: a label two options share, an empty label, or one with
 * surrounding whitespace would paste back as another value. The parser checks
 * this when the column is built and throws.
 */
export function createSelectChoiceParser(preset: SelectPreset): (text: string) => ParseResult {
  const options = preset.select.options;
  const parse = (text: string): ParseResult =>
    parseNonEmpty(text, (wanted) => {
      // A value is matched by its text only when it is a string, number or
      // boolean; any other value has no text a paste could name.
      const option =
        options.find((candidate) => candidate.label === wanted) ??
        options.find((candidate) => isPrimitiveValue(candidate.value) && cellValueToText(candidate.value) === wanted);
      return option ? { ok: true, value: option.value } : NO_MATCH;
    });
  for (const option of options) {
    const parsed = parse(option.label);
    if (!parsed.ok || !Object.is(parsed.value, option.value)) {
      throw new Error(
        `select: the option label ${JSON.stringify(option.label)} does not paste back as its own value. Give each option a distinct, non-empty label without surrounding whitespace.`,
      );
    }
  }
  return parse;
}

/**
 * Asks the row's search for the text, as the editor does, and matches the entries in
 * the answer: first by label, then by a value that copy writes as this text, which
 * may also be one the value lookup has loaded. Disabled entries are never matched, as
 * the editor never saves them. Text that names two entries matches neither: two
 * accounts named "Cash" are ordinary data, and the paste cannot tell which one was
 * meant. A search that fails leaves the text unread.
 */
export function createLookupChoiceParser(
  preset: LookupPreset,
): (text: string, context: CellTextContext) => Promise<ParseResult> {
  return async (text, context) => {
    const wanted = text.trim();
    if (wanted === "") return { ok: true, value: null };
    const { valueLookup, searchLookup } = lookupSourceForRow(preset, context.row) ?? preset.lookup;
    const found = await searchLookup?.search({ searchText: wanted, limit: LOOKUP_SEARCH_LIMIT }).catch(() => null);
    const offered = (found?.entries ?? []).filter((entry) => !entry.isDisabled);
    const byLabel = offered.filter((entry) => entry.label === wanted);
    if (byLabel.length > 1) return NO_MATCH;
    if (byLabel.length === 1) return { ok: true, value: byLabel[0].value };

    const byValue = [...offered, valueLookup.getEntryForValue(wanted), valueLookup.getEntryForValue(Number(wanted))]
      .filter((entry) => entry && !entry.isDisabled && cellValueToText(entry.value) === wanted)
      .map((entry) => entry!.value);
    return new Set(byValue).size === 1 ? { ok: true, value: byValue[0] } : NO_MATCH;
  };
}

function isPrimitiveValue(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}
