---
"@nuagrid2/core": minor
---

Rows are dimmed only while the rows of a new sort, filter or page are fetched.
Before, a table whose source reads the list again after each save was dimmed
after each save too. The view of a level has `areRowsOfOldQueryOrPage`, and its
box has `data-rows-of-old-query-or-page`.
