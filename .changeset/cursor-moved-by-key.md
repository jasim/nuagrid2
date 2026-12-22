---
"@strata/core": minor
---

The cursor moves by key, when the grid has keyboard focus. The grid sends each key as a new command, which a host may send too.

- `{ do: "key", key, pressedOn, shift, ctrl, alt, meta, rowsPerPage }` is a key as the browser names it, with the number of rows that fit in the viewport for Page Down and Page Up. `pressedOn` says where the key was pressed: `"cursor"` for the cursor's cell or row, or `"grid"` for the grid's outermost box, where only the keys that move the cursor do anything. The reply has `consumed`: true when the grid used the key, also when the cursor then stayed where it was, so that the page should not act on it too.
- Down and Up go through the rows in the order they are on the page: into the levels under an expanded row and out again, each level in the column last used in it, and from the grid's last row to its first and back. Page Down and Page Up stop at the edge. Ctrl or Cmd with Home, End, Up or Down goes to the grid's first or last row.
- Right, Left, Home and End move along a row. Tab and Shift+Tab go through every cell of the grid, or, with the cursor on a whole row, through its rows.
- Space or Enter on the cell with the expansion control shows or hides the row's details. A column says that its cells draw the control with `hasDetailsExpansionControl`, which `withDetailsExpansionControl` sets. With the cursor on a whole row, Right expands it and Left collapses it.
- With no cursor, a key that moves it puts it on the grid's first cell.
- Any other key, or one of these with other modifiers, changes nothing and is not consumed: the browser acts on it.
- The grid's one tab stop is its outermost box, which draws a ring while it has focus (`--nua-grid-focus-ring-width`, `--nua-grid-focus-ring-color`). Tab from the page arrives there and places no cursor; a key that moves the cursor then moves it and takes focus to its cell. Every other key there is left to the page, untouched, as is each key the grid does not use. Tab between cells does not leave the grid: Escape puts focus back on the box, and the next Tab or Shift+Tab leaves. That Escape is prevented, so a dialog around the grid stays open; an Escape on the box is not, and closes it.
- A level's Retry button is a tab stop too, and Enter or Space on it fetches the level again. A control that a host draws in a cell keeps its keys.
