---
"@nuagrid2/core": minor
---

Typing no longer goes on in another row when an answer from the data source
leaves out the row being edited, as when a filter drops it after its status was
changed, or when someone else removed it. Before, the cursor went to the next
row, and the rest of the text was saved there.

- The row that the cursor is on stays listed until the cursor leaves it, with
  its open editor and the levels under it. So does a row above the level that
  the cursor is in. It goes at once when the cursor moves to another row, or
  stays for good if a later answer has it again.
- It stands under the row or heading it was under, also when the answer has the
  groups in another order, or at the top when that went too. It is never shown
  in another group, and no collapsed group is expanded for it but its own.
- `RowView.isListedForCursor` is true for such a row. In React it has
  `data-listed-for-cursor` and a tooltip that says it is no longer in the list,
  and the column preset tints it: `--nua-grid-row-listed-for-cursor-background`.
- A row with no editable cell goes with the answer as before, and the cursor to
  the next row. So does a row that the user removes, once the remove is saved.
- A host that filters or replaces the rows itself will see the cursor's row stay
  too, if it can be edited. `moveCursor(null)` lets it go.
- In React the second press of a double press is on what the first was on, also
  when the first press moved the rows.
