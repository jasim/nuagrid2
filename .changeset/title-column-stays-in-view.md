---
"@nuagrid2/core": minor
---

In a table that is wider than its box, the column with `cardPlace: "title"` now
stays in view while the others scroll sideways. Settings that never did anything
are gone: `frozenColumnCount` and `getRowAttributes` of a level, the `{ colId }`
form of `rowHeaderColumn`, and `isRowHeader` in the props of `renderCell`. To
style rows by their data, give a row a `variant`, which is written as
`data-row-variant`.
