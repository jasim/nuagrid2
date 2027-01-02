---
"@nuagrid2/core": patch
---

Typing one letter over a cell of a `select`, `lookupValue` or `foreignKey`
column highlights the first match, and Enter or Tab saves it. Before, nothing
was highlighted until a second letter was typed, so Enter did nothing and Tab
saved nothing.

- In an empty `select` cell, a letter that is typed and then deleted no longer
  leaves the first option highlighted, which Tab then saved.
- The browser now types the opening letter into these editors. An app that calls
  `openEdit` on such a cell with a `typedSeed` gets an editor without that
  letter, as it already did for a `date` column.
