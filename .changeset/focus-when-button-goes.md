---
"@nuagrid2/core": patch
---

Keyboard focus stays in the grid when a button of the grid's own is removed
while it has focus: the Retry button of a level that failed, or a row's expand
chevron. Whatever removes it (its row is collapsed, the level is fetched again,
the row leaves the data), the grid's outermost box takes focus, and the next key
is the grid's. Before, focus fell to the page's `<body>`. Focus on a control the
host draws, or anywhere else on the page, is not taken.
