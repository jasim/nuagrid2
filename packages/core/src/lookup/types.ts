export type LookupValue = string | number;

export type LookupEntry = {
  readonly value: LookupValue;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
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

export type ValueLookup = {
  entryForValue(value: unknown): LookupEntry | undefined;
  loadMissingEntries(values: readonly unknown[]): Promise<void>;
};

export type SearchLookup = {
  cachedSearchResults(request?: LookupSearchRequest): readonly LookupEntry[];
  search(request?: LookupSearchRequest): Promise<LookupSearchPage>;
};

/** Where the entries of lookup values come from: by value, and by search where there is one. */
export type LookupSource = {
  readonly valueLookup: ValueLookup;
  readonly searchLookup?: SearchLookup;
};

export function isLookupValue(value: unknown): value is LookupValue {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export function lookupValueKey(value: LookupValue): string {
  return typeof value === "number" ? `n:${value}` : `s:${value}`;
}

export function lookupValueEquals(a: LookupValue, b: LookupValue): boolean {
  return typeof a === typeof b && a === b;
}
