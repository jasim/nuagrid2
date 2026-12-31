---
"@nuagrid2/core": minor
---

Rows of one level can stand under one another, and be collapsed.

- A row that a data source gives may have a `depth`, a whole number from 0. The
  deeper rows that follow a row are under it. A row without a `depth` is at 0.
- `{ do: "setRowExpanded", rowId, isExpanded }` hides or lists the rows under
  one row, and `{ do: "setAllRowsExpanded", path, areExpanded }` those of a
  level, or of every level with `path: null`. Detail levels are left as they
  are. `createGridRuntime` takes `areRowsExpandedByDefault`, true when it is
  left out.
- The view of a row has `depth`, `canExpandRow` and `isRowExpanded`.
- The expansion control's keys are for the rows under a row that has any, and
  for its detail levels otherwise. Space in that column no longer opens an
  editor.
- A command that would put the cursor on a hidden row is refused as `rowHidden`.
- The column with the expansion control draws it for the rows under a row, and
  stands as far in as the row's `depth`. With the CSS variable
  `--nua-grid-expand-chevron-order: -1` the control is before the content. Such
  a level has the role `treegrid` and its rows an `aria-level`.
- `layOutByParentKey(nodes, parentKeyField)` lays out flat rows, each with the
  key of its parent, as the last step of a host's `fetch`.
- The type of `InMemoryDataSource.fetch` says that it answers at once, and a
  host can call it without a signal.
- An editor that a page opens on a row it has just added keeps focus in React's
  StrictMode.
- `tree` is gone from a level's schema, and `LevelTreeConfig` with it. Nothing
  read it.
