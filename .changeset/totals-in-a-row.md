---
"@nuagrid2/core": minor
---

A column can say that a row's value in it already includes the values of the
rows under it, as the hours of a parent task that are the sum of the tasks under
it:

```ts
number({
  id: "hours",
  name: "Hours",
  isRolledUp: true,
  edit: { canEdit: (row) => !row.values.isParent },
});
```

- The sum of the highlighted cells counts such a value and passes over the rows
  under it, so every amount is counted once, whether the parent is expanded or
  collapsed. `appendTotalRow` leaves the parent's value out. `isRolledUp` locks
  nothing, so lock the cell with `canEdit`. Without it a column is as it was.
- A group heading in a column with `aggregate: "sum"` now counts in the sum of
  the highlighted cells, and its rows are passed over. Before, a collapsed group
  was missing from the sum. A heading with another aggregate is still not
  counted.
- `RowNode.kind` no longer takes `"computed-record"`. Send a `record`, and say
  `isRolledUp` and `canEdit` on the columns whose values are totals.
- `RowCapabilities.isSummable` is now `summing`, which is `"own"`, `"aggregate"`
  or `"none"`.
