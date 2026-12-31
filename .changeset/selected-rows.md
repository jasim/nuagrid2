---
"@nuagrid2/core": minor
---

The user can select rows that are apart from each other, and your app can offer
something for them, such as "Delete 3 rows":

- A level with `rowHeaderColumn: "empty-selectable-cell"` draws a checkbox at
  the start of each row and one in its header, which selects every row of the
  level. Shift+press selects from the last row selected to this one. They stay
  in view when the columns scroll sideways.
- Shift+Space selects or deselects the rows of the range, or the cursor's row,
  in a level with checkboxes. It no longer types a space into the cell in any
  level.
- A row stays selected while it is listed: a sort, a refetch and scrolling keep
  it, and a filter, a page turn and a collapse deselect the rows they take away.
- `topics.selectedRows()` gives the ids of the selected rows. The commands
  `setRowsSelected` and `setAllRowsSelected` select them from your code. A row's
  view has `isSelected` and `isSelectable`.
