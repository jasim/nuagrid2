---
"@nuagrid2/core": minor
---

A search in a tree shows which rows are matches, and opens the rows above them.

A data source that returns the rows above a match writes `isContextOnly: true`
on those that did not match themselves. The grid mutes them, and expands such a
row when it first becomes one, so that no match is hidden under a collapsed row.
The preset styles `[data-context-only="true"]` with
`--nua-grid-context-only-color`. It had a rule for `[data-tree-context="true"]`,
which nothing wrote.
