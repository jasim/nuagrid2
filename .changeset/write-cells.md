---
"@nuagrid2/core": minor
---

A data source can save. It may have a `commit(path, operations)`, which gets the
changes to the rows of one level and answers with exactly one `CommitResult` for
each, in order: `saved`, with what the row then holds, `refused` with a reason,
or `unclear` when it cannot say. An insert that is saved must be answered with
the saved row. When `commit` throws or rejects, each save of the call is
unclear, with the error as its reason. Any other answer than that is an error,
such as a list that is too short or too long, an unknown status, or a new row
saved without its row: the `"error"` listeners are told, and each save of the
call is unclear with that error as its reason. Its `levelAbilities` say, by
level name, whether rows can be written (`canWrite`, true when there is a
`commit`).

What a save changed beyond its answer, such as other rows, their order or a
level further up, is for the data source to report with `subscribeRowsChanged`,
once the save is made. The grid fetches nothing by itself after a save that was
confirmed. After an unclear one it fetches the level and those above it again.

`createInMemoryDataSource` has a `commit`. It changes its rows, and reports the
change as it does for `updateRows`.

`runtime.writeCells(path, cells)`, which is the command
`{ do: "writeCells", path, cells }`, writes cells of rows that a level lists.
They show their new values at once, and the data source is asked to save them, a
row at a time. A write whose save fails stays in its cell until it is retried or
cancelled, or the cell is written again. A cell that cannot be written refuses
the command: `notWritable` is new among the reasons. The grid's
`hasUnfinishedWrites` is true while a write is not saved.

A cell whose write is not saved says so. Its view, and what `renderCell` is
given, have `writeState`: `{ status: "saving" }`, or
`{ status: "refused" | "unclear", reason }`, or undefined for the row's own
value. They also have `writeId`, which names the write.
`runtime.retryWrite(path, writeId)` saves a failed write again, and
`runtime.cancelWrite(path, writeId)` takes back one that failed or was not sent
yet, so the row's own value shows. Neither needs the level to be open. They are
refused with `noSuchWrite`, `writeNotFailed` or `writeSent`.

In React the cell's `data-cell-status` is `saving`, `refused` or `unclear`, and
its tooltip gives the reason of a failure. The column preset dims a value that
is being saved, and marks the corner of a cell whose save was refused or could
not be confirmed. Its variables are `--nua-grid-cell-saving-opacity`,
`--nua-grid-cell-refused-mark-color` and `--nua-grid-cell-unclear-mark-color`:
the first two were `--nua-grid-cell-pending-opacity` and
`--nua-grid-cell-rejected-mark-color`.

`topics.failedWrites()` lists the writes that failed, in the order they were
made, also when their level is closed or their row is no longer listed. Each has
`path`, `writeId`, `kind` (`"set"` for a cell), `rowKey`, `colId`, `value`,
`rowValues` (the row as last shown before the write) and `failure`.
`runtime.on("writeSaved", listener)` and `runtime.on("writeFailed", listener)`
are called once for each write when its answer comes. A failure is not told when
the cell was written again in the meantime.
