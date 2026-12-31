---
"@nuagrid2/core": minor
---

The user can copy cells and paste into them:

- Copy puts the cells of the range, or the cursor's cell, on the clipboard as
  tab-separated text, which a spreadsheet reads. Every row of the range has a
  line, a group's heading and a subtotal too.
- Paste writes such text to existing rows, in one commit. One value fills the
  range. A paste adds no rows.
- `NuagridRoot` takes `onPasted`, which is told what was written and what did
  not go in, with the reason. Without it the user is not told what was skipped.
- `placePaste`, `rowsOfText` and `textOfCells` are exported, for a host with a
  copy or a paste of its own.
- A percentage column copies 0.4 as `40%`, so that it pastes back as 0.4.
