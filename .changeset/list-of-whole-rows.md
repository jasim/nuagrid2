---
"@nuagrid2/core": minor
---

A grid can be a list that the user picks rows from. With `cursorStopsOn: "row"`
in its schema the cursor is always on a whole row, and a press or an arrow key
selects the row it comes to. Shift with a press or an arrow selects a run, and
Ctrl, Cmd or the checkbox adds one row or takes one off. Copy takes the selected
rows.

The line under the row that the cursor's cell is in has the cursor's colour, so
the eye can follow the row in a wide table. The stylesheet no longer has rules
for `data-row-active`, which no row ever had, and the variables
`--nua-grid-row-active-background`, `--nua-grid-row-active-selected-background`
and `--nua-z-row-indicator` are gone with them.

On a Mac, Ctrl with a press opens the menu and no longer ends the range first.
