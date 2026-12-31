---
"@nuagrid2/core": minor
---

A level is named by its path, and a row by its row id alone. The level id is
gone.

At most one level is open at a path, so the path names it. A level that closes
and opens again at the same path is the same level, starting afresh: it fetches
its rows again, and an answer to a fetch made before it closed is ignored.

Breaking changes, with what to write instead:

- Commands: `{ do: "setDetailsExpanded", levelId, rowId, expanded }` is
  `{ do: "setDetailsExpanded", rowId, expanded }`, and
  `{ do: "refetch", levelId }` is `{ do: "refetchWhenShown", path }`. A command
  for a level that has closed is refused as `noSuchLevel`, as before; once the
  level is open again, the command is taken.
- Topics: `topics.level`, `topics.rowSequence` and `topics.listedRows` take a
  `LevelPath`; `topics.row(rowId)`, `topics.rowValues(rowId)` and
  `topics.cell(rowId, colId)` take no level.
- Views: `GridView.rootLevelId` is gone; the root's path is
  `rootPath(schema.rootLevel)`. `CursorView` has no `levelId`. `RowView.details`
  lists the `LevelPath` of each open detail level.
- The `LevelId` type is no longer exported.
