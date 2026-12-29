---
"@strata/core": minor
---

Page Down and Page Up go by one view, also when orders are expanded.

- The rows that fit whole in the next view are counted, in lists of any depth.
  Before, the height of the view was divided by the height of the cursor's row,
  so a press passed rows that were never in view. The height of the header at
  the top is no longer counted, so in a plain list a press goes one row less
  far.
- In a grid created with `mountedRows: "reported"`, a key that leads to a row
  far out of view mounts and measures the rows there before the page is painted.
  The cursor is then whole in view, among its neighbours.
