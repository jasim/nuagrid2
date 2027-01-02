---
"@nuagrid2/core": minor
---

A data source can send rows that the user only looks at, such as a blank line or
a banner, as nodes of `kind: "static"`.

- The cursor passes over a static row, on a cell and on a whole row. So do the
  keys that extend a range of cells, and a press on it leaves the cursor where
  it is. It cannot be selected, edited, opened or removed.
- It draws a cell only where it has a value.
- Static rows at depth 0 that end a level stay below its new rows, as a total
  does, and `createInMemoryDataSource` keeps static rows under any filter.
- The row kind and the row namespace `"chrome"`, which nothing could send, are
  now `"static"`.
