---
"@nuagrid2/core": minor
---

A right click on a cell opens a menu:

- "Copy" gives what Ctrl+C gives. "Copy with headers" gives the same text with a
  line of the columns' names above it.
- `NuagridRoot` takes `renderCellMenuItems`, which draws the host's own items
  below these two. It is given the `path`, the `row` and the `column` of the
  cell, and draws with `GridMenuItem`, `GridMenuLinkItem` and
  `GridMenuSeparator`, which are exported.
- A right click outside the range of highlighted cells moves the cursor to the
  cell first, and one in the range keeps the range.
- `textOfCells` takes the headers as a third argument, for a host with a copy of
  its own.
- A column's `copy` no longer has `columns`, which the grid never read. Each
  column of the range is one column of the copy, with or without headers.
