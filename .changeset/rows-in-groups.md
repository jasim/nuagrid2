---
"@nuagrid2/core": minor
---

Rows of one level can stand in groups, each under a heading with a label, a
count and totals.

- `layOutByGroups(nodes, groupBy, columns)` puts flat rows under headings, by
  the values of one column or more, as the last step of a host's `fetch`. The
  options `group` and `aggregate` of a column say how it groups and totals.
- A data source may give nodes of kind `group-header`, with `group`: the
  heading's label and count. Its totals are in `values`.
- Enter and Space on any cell of a heading, or with the cursor on the whole row,
  expand and collapse it. A heading cannot be edited, written or removed, and
  has no detail levels.
- The column with the expansion control shows a heading's label and count. In
  another column `renderCell` is called for a heading only where it has a total.
- What is typed in a text or date editor is kept when its row moves, also in
  React's StrictMode, where the next key replaced it.
- `grouping` is gone from a level's schema, with `LevelGroupingConfig` and
  `areGroupsExpandedByDefault`. Nothing read it.
