---
"@nuagrid2/core": minor
---

`foreignKey` and `lookupValue` columns work with names that are on a server:

- The cells on screen ask for the names they lack, all in one call, and a cell
  is drawn again when its name comes or changes. A `ValueLookup` has a new
  required member for this, `subscribeEntriesChanged` (breaking).
- The editor searches as the user types. Its list says "Searching…" until the
  answer is there, and "Search failed." when there is none.
- A paste searches for each pasted name.
- `SearchLookup.getCachedEntries` is gone (breaking). `search` answers what it
  knows already.
- `LookupEntry`, `LookupValue`, `ValueLookup`, `SearchLookup`,
  `LookupSearchRequest` and `LookupSearchPage` are exported as types.
