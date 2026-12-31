---
"@nuagrid2/core": minor
---

Down on the last row of a list in pages leads to the pager.

- When the root list has a next page, ArrowDown on the grid's last row leaves
  the cursor where it is and sends the `dom` notice
  `{ kind: "focusPager", button: "next" }` with the root list's path. ArrowUp on
  the first row sends `button: "previous"` when an earlier page exists. Enter in
  an editor on the last row saves the edit and then does the same as ArrowDown.
- The page does not turn until the user presses the pager's button. A host with
  its own pager listens with `runtime.onDomNotice` and may focus the button at
  once. If no pager takes focus, it stays on the cursor.
- On the last page, and in a list without pages, ArrowDown wraps to the first
  row as before. Tab, Page Down and Ctrl+End never lead to the pager. The pages
  of a detail list do not count, so ArrowDown passes through it.
