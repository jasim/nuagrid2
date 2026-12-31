---
"@nuagrid2/core": minor
---

Rows can be added and removed, in the grid and by a host. The README's "New rows
and removes" has the whole of it.

- A level whose schema has `options: { canCreateDrafts: true }`, and whose data
  source can write it, has a blank row below its rows, and above a total that
  ends them. Typing in it makes a new row, which is saved when the user goes to
  another row.
- `runtime.addDraft(path, values?)` adds a new row, and its reply has the
  `rowId`. `runtime.submitDraft(path, rowKey)` saves it and
  `runtime.removeRows(path, rowKeys)` removes rows: both resolve with a
  `WriteOutcome`, `removeRows` with one for each row. Each is also a command.
  `notADraft` and `rowBeingSaved` are new among the refusals.
- An insert that a data source is given has `values` and no key, where it had a
  `node` and a `rowIndex`. The data source makes the key and answers with the
  saved row. `createInMemoryDataSource` takes a `createRowKey`, and counts keys
  of its own without one. A row whose key begins with `nuagrid2:draft:` is
  refused, as the grid names its new rows so.
- The view of a row has `kind`, and `source` in place of `node`: for a row of
  kind `draft` it is the new row, and `source.writeId` is null for the blank
  one. It also has `writeState` and `writeId`, for the save or remove of the
  whole row. An entry of `topics.failedWrites()` has a `kind`, which says
  whether a cell, a new row or a remove failed.
- `levelPathOf(rowId)` gives the path of the level a row is in.
- In React a row's `data-row-status` is `saving`, `refused` or `unclear`, and
  its tooltip gives the reason of a failure. The column preset dims a row that
  is being saved and tints one that failed: `--nua-grid-row-saving-opacity` and
  `--nua-grid-row-failed-background`.
- `<FailedWritesList runtime={runtime} />` lists every failed save, also of a
  level that is closed, with Retry and Cancel edit. The grid draws no list
  itself: mount it where the page wants it.
