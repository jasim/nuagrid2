---
"@nuagrid2/core": minor
---

A host can show one row: `await runtime.focusRow(rowId)` expands the rows above
it, waits for the rows of a detail level that was not open, puts the cursor on
the row and scrolls to it. `focusRow(rowId, { colId })` chooses the column. The
`outcome` says whether the row was found. Under a pager it looks on the loaded
page only. `cancelFocusRow()` ends one that waits, and so does any move of the
cursor.
