---
"@nuagrid2/core": minor
---

A grid can be told which rows its renderer has mounted, and then fetches detail
rows only for those.

- `createGridRuntime` takes `mountedRows`. With `"all"`, the default, every row
  counts as mounted and nothing changes. With `"reported"` no row does until the
  renderer reports it. The runtime has the choice as `runtime.mountedRows`.
- The command is `{ do: "setMountedRows", path, rows: { from, to } }`, where
  `rows` are positions among the listed rows of the level, `to` not included.
  The detail levels of the expanded rows that came in are opened, and fetched
  when they are out of date.
- A fetch under an expanded row that is no longer mounted is cancelled, unless a
  promise waits for it, and is sent again when the row is mounted again. Rows
  that had arrived are kept, and a row that is not mounted can still be written
  and hold the cursor.
- After a sort, a new row, a removal or the collapse of an outline row, the rows
  now at the mounted positions get their detail rows without another report.
- A report is refused with `mountsAllRows` in a grid of `"all"`, and with
  `noSuchLevel` for a level that is not open.
