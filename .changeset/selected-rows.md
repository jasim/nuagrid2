---
"@nuagrid2/core": minor
---

The user can select rows that are apart from each other, and your app can offer
something for them, such as "Delete 3 rows":

- Ctrl+press or Cmd+press on a cell selects or deselects its row, which is then
  highlighted. With Shift as well it selects from the last row selected to this
  one. Shift+Space selects or deselects the rows of the range, or the cursor's
  row, and no longer types a space into the cell.
- A level with `rowSelector: rowCheckboxes` has a checkbox at the start of each
  row and one in its header, which selects every row of the level. Your app can
  draw a control of its own there with `renderInRow` and `renderInHeader`. They
  stay in view when the columns scroll sideways. `rowSelector` takes the place
  of `rowHeaderColumn`, which you can take out of your schemas.
- `options: { areRowsSelectable: false }` keeps the rows of a level from being
  selected.
- A row stays selected while it is listed: a sort, a refetch and scrolling keep
  it, and a filter, a page turn and a collapse deselect the rows they take away.
- `topics.selectedRows()` gives the ids of the selected rows, and
  `topics.selectedRowCount(path)` how many they are in a level, or in the whole
  grid with `null`, which costs next to nothing however many there are. The
  commands `setRowsSelected` and `setAllRowsSelected` select them from your
  code. A row's view has `isSelected` and `isSelectable`.
