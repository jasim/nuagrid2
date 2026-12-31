---
"@nuagrid2/core": minor
---

The grid saves many rows with one call of a data source's `commit`. `operations`
now has every write that waits, of one kind (changed cells, new rows, or
removals) and of one level. Before, it had the cells of one row, one new row, or
one removal, and the next row waited for the answer.

- A `writeCells` or a `removeRows` of many rows is one call, and one round trip
  to the server. Writes made while a call is out go together in the next.
- `commit` still answers with one result for each operation, in order. Some rows
  can be refused while the others are saved, and each failed cell is marked by
  itself.
- When `commit` throws or rejects, every write of the call is marked `unclear`,
  which can now be many rows.
- A call can hold thousands of operations, and the grid sets no limit. A data
  source whose server takes fewer at a time sends them in parts.
