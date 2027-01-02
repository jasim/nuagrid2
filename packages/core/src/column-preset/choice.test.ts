import { describe, expect, it, vi } from "vitest";
import type { LevelRow } from "../core/shared";
import type { LookupEntry, LookupSource, SearchLookup } from "../lookup";
import type { CellTextContext, ParseResult } from "../react/schema";
import { createSelectChoiceFormatter } from "./choice";
import { lookupValue } from "./columns";
import { formatText } from "./format";
import type { SelectPreset } from "./preset";
import type { LookupColumnOptions } from "./types";

const status: SelectPreset = {
  kind: "select",
  layout: { align: "left", width: "select" },
  select: { options: [{ value: "in_progress", label: "In progress" }] },
};

describe("the text of a select value", () => {
  it("is its option's label, and the value itself when no option has it", () => {
    const textOf = createSelectChoiceFormatter(status, formatText);
    expect(textOf("in_progress")).toBe("In progress");
    expect(textOf("archived")).toBe("archived");
  });
});

/** A lookup whose search finds `searched` by label or id, and whose page has read `loaded`. */
function createLookup(searched: readonly LookupEntry[], loaded: readonly LookupEntry[] = []) {
  const search = vi.fn<SearchLookup["search"]>(async ({ searchText = "" } = {}) => ({
    entries: searched.filter(({ value, label }) => label.includes(searchText) || String(value) === searchText),
  }));
  const lookup: LookupSource = {
    valueLookup: {
      getEntryForValue: (value) => loaded.find((entry) => entry.value === value),
      loadMissingEntries: async () => {},
      subscribeEntriesChanged: () => () => {},
    },
    searchLookup: { search },
  };
  return { ...lookup, search };
}

/** What a customer column reads from `text` pasted into a cell of a row with `values`. */
function readPasted(
  text: string,
  options: Partial<LookupColumnOptions> & LookupSource,
  values: Record<string, unknown> = {},
): ParseResult | Promise<ParseResult> {
  const column = lookupValue({ id: "customer", name: "Customer", ...options });
  return column.edit!.parseText!(text, { column, row: { values } as LevelRow } as CellTextContext);
}

describe("text pasted into a lookup column", () => {
  const northwind = { value: 17, label: "Northwind" };
  const harbor = { value: 18, label: "Harbor Books" };
  const lumen = { value: 19, label: "Lumen" };
  const atlas = { value: "EU-3", label: "Atlas" };
  const closed = { value: 20, label: "Closed shop", isDisabled: true };
  // A search that found Northwind has also put it among the loaded entries.
  const lookup = createLookup([northwind, harbor], [northwind, lumen, atlas, closed]);

  it.each([
    ["a label with spaces around it", " Northwind ", { ok: true, value: 17 }],
    ["no text, which clears the cell", " ", { ok: true, value: null }],
    ["an id that the search finds", "18", { ok: true, value: 18 }],
    ["an id that the search finds and the page has read", "17", { ok: true, value: 17 }],
    ["a number id that only the page has read", "19", { ok: true, value: 19 }],
    ["a text id that only the page has read", "EU-3", { ok: true, value: "EU-3" }],
    ["the id of a disabled entry", "20", { ok: false }],
  ])("reads %s", async (_what, text, result) => {
    expect(await readPasted(text, lookup)).toEqual(result);
  });

  it("is searched for without the spaces, in as many entries as the editor lists", async () => {
    lookup.search.mockClear();
    await readPasted(" Lumen ", lookup);
    expect(lookup.search.mock.calls).toEqual([[{ searchText: "Lumen", limit: 50 }]]);
  });

  it("is searched for among the choices of its row, where the row has its own", async () => {
    const ofEurope = createLookup([{ value: "EU-17", label: "Northwind" }]);
    const getLookupForRow = (row: LevelRow) => (row.values.region === "EU" ? ofEurope : undefined);
    const options = { ...lookup, getLookupForRow };
    expect(await readPasted("Northwind", options, { region: "EU" })).toEqual({ ok: true, value: "EU-17" });
    expect(await readPasted("Northwind", options, { region: "US" })).toEqual({ ok: true, value: 17 });
  });

  it("is read by the column's own `parse` where the host gives one", async () => {
    const parse = (text: string): ParseResult => ({ ok: true, value: Number(text.replace("C-", "")) });
    expect(await readPasted("C-42", { ...lookup, parse })).toEqual({ ok: true, value: 42 });
  });
});
