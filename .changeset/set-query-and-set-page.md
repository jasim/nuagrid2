---
"@nuagrid2/core": minor
---

A host can sort, filter and turn the pages of a level.

- `await runtime.setQuery(path, query)` replaces the level's query and shows its
  first page. `await runtime.setPage(path, { number })` shows another page of
  the same query. Both resolve with the `outcome` `"ready"` once the new rows
  are in the grid, `"error"` when the fetch failed, or `"unchanged"` when the
  level has that query or page already, for which nothing is fetched. The
  commands are `{ do: "setQuery", path, query }` and
  `{ do: "setPage", path, page }`.
- An edit that is open in the level is saved first, and both are refused with
  `editUnparsed` while its editor holds text that cannot be parsed. `setPage` is
  refused with `noSuchPage` for a number that is not a whole number from 1.
  Neither is refused for a write or a failed save in a level below.
- The rows on screen stay until the answer comes, and also when it fails. When
  the answer does not have the cursor's row, the cursor goes to the first row,
  or to the last row after a turn to an earlier page.
- `createGridRuntime` takes `initialQueries` and `initialPages`, by level name.
- The `level` topic's view has `query`, which is what the level asks for, and
  `page`, which is the page on screen, or null for a whole list.
- A data source that answers with a `page` must answer the page it was asked
  for. Any other fails the fetch.
- The blank row and the new rows that are not saved are listed only at the end
  of the list: on the last page, or when the answer has no page. While the
  cursor is on one of them they stay, so a save that fills the page does not
  interrupt someone who adds rows one after another. `addDraft` is refused with
  `notWritable` on any other page.
