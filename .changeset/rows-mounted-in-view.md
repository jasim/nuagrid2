---
"@strata/core": minor
---

A grid created with `mountedRows: "reported"` mounts only the rows in view, so a
list of 100,000 rows is drawn as fast as a short one.

- Each list mounts the rows that the user can see and ten rows' height on each
  side, and reports them with `setMountedRows` itself. Empty blocks as tall as
  the other rows keep the scrollbar right. It makes no difference whether the
  grid scrolls in a box of the host, in its own, or with the page.
- The rows under an expanded row are a list of their own, and only those in view
  are mounted there too.
- The row with the cursor stays mounted wherever the user scrolls, so keyboard
  focus and the text in an open editor are kept.
- Rows may differ in height. When rows above the view turn out taller or shorter
  than was thought, the rows in view stay where they are. The detail rows of an
  expanded row take up their usual height while they load.
- Each list has `aria-rowcount`, and each row `aria-rowindex`, since the page no
  longer has every row.
- The rows that were left out are not on the page, so the browser's own search
  does not find them.

With `mountedRows: "all"`, the default, nothing changes. For now, lists that are
taller than a browser can draw (about 33,000,000 px in Chrome) must not use
`"reported"`: the grid fails when the user scrolls to their end.
