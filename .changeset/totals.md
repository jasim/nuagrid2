---
"@nuagrid2/core": minor
---

A level of rows can end in a total.

- The rows of kind `summary` at depth 0 that end a level stay below its new rows
  and its blank row, and a new row that is saved goes above them. Every other
  `summary`, such as an opening balance or a group's subtotal, stays where the
  data source put it.
- `appendTotalRow(nodes, columns, totalRow)` adds a total as the last step of a
  `fetch`, from the `aggregate` of the columns. It does not count headings or
  other rows that hold totals already.
- A summary row draws nothing in a column where it has no value, and stands out
  by a line above it and heavier text. `--nua-grid-summary-row-border` and
  `--nua-grid-summary-row-weight` change them. A heading, too, now draws nothing
  where its total is `null` or `""`.
- `chromeRows` is gone from the answer to a save, and `childChromeRows` from
  `RowNode`. The grid drew neither. A total is a node of kind `summary`.
