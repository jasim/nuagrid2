---
"@nuagrid2/core": minor
---

The in-memory data source sorts and filters.

- `createInMemoryDataSource(rows, { columns: { orders: orderColumns } })` takes
  the columns of each level. Its `fetch` then sorts by `query.sort` and filters
  by `query.filter`. After a save it places only the rows that changed.
- A sort uses the column's `sortKeys`, or its `compare`. A fetch fails, and the
  error names the column, when a sorted column has neither, or when a filter
  condition does not suit its column.
- A level that is given no columns cannot be sorted or filtered, and a fetch
  that asks for either fails.
