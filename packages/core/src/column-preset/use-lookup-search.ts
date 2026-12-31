import { useEffect, useState } from "react";
import { LOOKUP_SEARCH_LIMIT, type LookupEntry, type SearchLookup } from "../lookup";

/** What is known of the search for the text in the editor. */
export type LookupSearchState =
  | { readonly kind: "searching" }
  | { readonly kind: "found"; readonly entries: readonly LookupEntry[] }
  | { readonly kind: "failed" };

const SEARCHING: LookupSearchState = { kind: "searching" };

/** Searches for `searchText` each time it changes. An answer for an earlier text is dropped, however late it comes. */
export function useLookupSearch(searchLookup: SearchLookup, searchText: string): LookupSearchState {
  const [last, setLast] = useState<{ readonly searchText: string; readonly state: LookupSearchState } | null>(null);
  useEffect(() => {
    let isLatest = true;
    const show = (state: LookupSearchState) => {
      if (isLatest) setLast({ searchText, state });
    };
    searchLookup.search({ searchText, limit: LOOKUP_SEARCH_LIMIT }).then(
      ({ entries }) => show({ kind: "found", entries }),
      () => show({ kind: "failed" }),
    );
    return () => {
      isLatest = false;
    };
  }, [searchLookup, searchText]);
  return last?.searchText === searchText ? last.state : SEARCHING;
}
