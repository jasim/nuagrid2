---
"@nuagrid2/core": minor
---

The user can highlight a rectangle of cells, empty them, and fill a column of
them:

- Dragging, Shift+press, and Shift with an arrow, Home, End or page key
  highlight cells of one level. Escape ends the range and keeps the cursor.
- Delete and Backspace empty the cells of the range, or the cursor's cell, in
  one commit. They leave a column with `isBackspaceCellClearDisabled` as it is.
- A value typed in a range of one column and saved with Enter goes to all its
  cells that can be edited.
- `topics.cellRange()` gives the range, and the command `extendRange` extends
  it. A cell's view has `isInRange`, and in the DOM the cell has `data-in-range`
  and `aria-selected`.

The grid now takes these keys on a cell. Before, it left them to the page.
