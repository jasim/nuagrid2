---
"@nuagrid2/core": minor
---

Key presses, hovers and column drags are faster in a grid that mounts thousands
of rows (`mountedRows: "all"`), because the browser no longer styles, lays out
or paints the cells of the rows out of view. The rows are still in the document,
so "find in page" finds their text.

A row now cuts off anything that its cells draw outside it, except while an
editor is open in the row. If your `renderCell` opens a popup, draw the popup in
a portal.
