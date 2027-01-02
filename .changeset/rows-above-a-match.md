---
"@nuagrid2/core": minor
---

A search in a tree shows which rows are matches, and opens the rows above them.

A search for "mango" also returns "Fruits", so that the user sees where "Mango"
belongs. The data source writes `isListedOnlyForSearchResultDescendant: true` on
such a row, which did not match itself. The grid mutes it, and expands it when
the rows of a new search arrive, so that no match is hidden under a collapsed
row. The preset styles `[data-listed-only-for-search-result-descendant="true"]`
with `--nua-grid-listed-only-for-search-result-descendant-color`. It had a rule
for `[data-tree-context="true"]`, which nothing wrote.
