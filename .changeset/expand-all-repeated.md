---
"@nuagrid2/core": patch
---

Expand All or Collapse All on a level, or on the whole grid, when every row it
covers already is as asked (rows that left the data and were set one at a time
count too) changes nothing and redraws nothing. When it does change rows, levels
that were already shown, with their own rows as they were, are no longer walked
again.
