---
"@nuagrid2/core": minor
---

A column's width no longer depends on the text in its cells. Each row lays
itself out, so writing a cell in a long level is much faster, and a column does
not change width while rows load or cells are edited.

A header or a value that is too long for its column stays on one line and ends
in an ellipsis. Numbers and headers were cut with no mark, and a lookup value
without an entry, text in a `boolean` column and plain text returned by a
`renderCell` wrapped, which made the row taller. A `multiLine` text column still
shows several lines, and an element returned by a `renderCell` is still yours to
style.

Columns that were given no width, and those that name one of these widths, have
new limits:

- `compact`, which `identifier` and `boolean` columns have by default, is 72 to
  104 px.
- `select`, which `select` columns have by default, is 96 to 160 px.
- `fill`, which `text` columns have by default, is at least 120 px, where it
  could shrink to nothing. The grid scrolls sideways instead. A column made
  without a preset is the same.
- A column of a custom kind is 96 to 160 px by default.

To give a column more room, state its limits:
`width: { minimum: 160, maximum: 240 }`.

Breaking changes, with what to write instead:

- The width `"content"` is removed. Write limits, `{ minimum, maximum }`.
- The width `{ track }` is removed. A fixed width is
  `{ minimum: 200, maximum: 200 }`, and `{ track: "minmax(200px, 1fr)" }` is
  `{ minimum: 200 }`.
- `trackForColumn` and `templateColumns` no longer take the floors of columns
  that fill as their last argument. `trackForColumn` now rounds a width the user
  dragged and holds it to at least 48 px, as `templateColumns` does, and a
  minimum given for `fill` also applies to a column without a width.
- The root element of a level, its header and its body are blocks and not CSS
  grids. Each row sets its own `grid-template-columns`, from
  `--nua-grid-template-columns`. A host that sets this variable itself, as to
  apply widths the user dragged, must also set `--nua-grid-minimum-width` and
  `--nua-grid-maximum-width`, in pixels or `none`. The new `levelWidthLimits`
  gives both, from the same arguments as `templateColumns`.
