export type LookupValue = string | number;

export type LookupEntry = {
  readonly value: LookupValue;
  readonly label: string;
  readonly description?: string;
  readonly isDisabled?: boolean;
  readonly meta?: unknown;
};

export type LookupSearchRequest = {
  readonly searchText?: string;
  readonly limit?: number;
  readonly cursor?: string | null;
};

export type LookupSearchPage = {
  readonly entries: readonly LookupEntry[];
  readonly nextCursor?: string | null;
};

/** The entries of values, such as the name of the customer with the id 17. The host keeps them. */
export type ValueLookup = {
  /**
   * The entry of `value`, or undefined while it is not loaded. It is the same object
   * until the entry changes, and another one once it has, because a cell is drawn again
   * when its entry is another object (`useSyncExternalStore`).
   */
  getEntryForValue(value: unknown): LookupEntry | undefined;
  /** Loads the entries of those of `values` that are not loaded and not being loaded. */
  loadMissingEntries(values: readonly unknown[]): Promise<void>;
  /**
   * Calls `listener` once for each load or change, however many entries it brought,
   * until the returned function is called. Never call it once for each entry, because
   * every mounted cell of the column reads its entry again at each call. A lookup whose
   * entries never change has nothing to call, and returns a function that does nothing.
   */
  subscribeEntriesChanged(listener: () => void): () => void;
};

/** The entries that a search finds, for the editor's list and for pasted labels. */
export type SearchLookup = {
  /**
   * The entries to offer for the text. The editor calls it for each text that the user
   * types, and a paste for each cell, so the same text comes again and again: answer it
   * from what was found before, or with the promise of the search that is under way.
   */
  search(request?: LookupSearchRequest): Promise<LookupSearchPage>;
};

/** How many entries the editor lists, and how many a paste looks through. */
export const LOOKUP_SEARCH_LIMIT = 50;

/** Where the entries of lookup values come from: by value, and by search where there is one. */
export type LookupSource = {
  readonly valueLookup: ValueLookup;
  readonly searchLookup?: SearchLookup;
};

export function isLookupValue(value: unknown): value is LookupValue {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

/** `value` as a React key, which is text: the number 17 and the string "17" are two values. */
export function lookupValueKey(value: LookupValue): string {
  return typeof value === "number" ? `n:${value}` : `s:${value}`;
}

export function lookupValueEquals(a: LookupValue, b: LookupValue): boolean {
  return a === b;
}
