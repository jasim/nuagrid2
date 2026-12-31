---
"@nuagrid2/core": minor
---

A cell that shows only text is now one element instead of three, so a grid with
thousands of rows appears sooner. These cells are text, identifier, number,
currency, percentage, date, select, lookup and foreign key cells, and those
whose `renderCell` returns a string, a number, nothing, or `defaultContent` as
it was given. A cell keeps its inner `cell-content` box when it holds an
element, such as a `renderCell` or `renderEntry` that returns one, an expand
control, a boolean icon, `multiLine` text or a timestamp, and while its editor
is open. `defaultContent` can still be wrapped in an element of yours, and looks
the same there.

`verticalAlign`, `"center"` or `"top"`, says where a cell's content sits in a
row that another cell makes taller. Set it on the grid's schema, a level or a
column. A column's own comes first, then its level's, then the grid's. With
`"top"`, a cell that shows only text has one element more.

What looks different:

- In a tall row, content is centered. It was at the top. For that, set
  `verticalAlign: "top"` on the grid's schema.
- A column's `align` now works. It was ignored except by numbers and
  identifiers, whose built-in text was always set to the right. A number,
  currency, percentage or identifier column whose `renderCell` draws its own
  content therefore moves to the right; set `align: "left"` to keep it where it
  was. The icons of a `boolean` column are now in the middle, as its default
  `align` says. An `identifier` column's default `align` is now `"right"`, where
  its text already was. Headers stay at the left.

Breaking changes, with what to write instead:

- CSS for `[data-grid-part="cell-content"]` or `[data-grid-part="text-cell"]`
  does not reach a cell that shows only text. Write it for
  `[data-grid-part="cell"]`; `[data-grid-part="cell"][data-font]` is only the
  cells that hold their text themselves. `data-tone` is on the same element.
- A `color`, font or `padding` you set on `[data-grid-part="cell"]` now replaces
  that of the cell's text, such as the red of a negative number. Leave out the
  cells whose look you want to keep, for example with `:not([data-tone])`.
- The `--nua-*` variables work as before, with one exception. A cell that shows
  only text now has the color of its text, so a column border or cursor ring
  that is `currentcolor`, or has no color, takes the text's color. Give it a
  color.

Centering needs Chrome 123, Safari 17.4 or Firefox 125. In an older browser the
text of a cell that shows only text is at the top of its cell. `1em` in
`--nua-cell-padding` and `--nua-row-height` is measured by the grid's font size,
which needs Firefox 128; before that, it is measured by the font size of the
cell's text.
