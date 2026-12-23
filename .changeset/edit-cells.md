---
"@strata/core": minor
---

A cell can be edited in the grid. Enter, a double press or a typed character
opens its column's editor over it, for a column with `edit` in a level that its
data source can save.

- Enter in the editor saves and goes down a row. Tab and Shift+Tab save and go
  to the next or previous cell, and open its editor if the column lists the new
  start `"tab"` in `startsOn`. The column presets list it, but for `boolean`:
  Tab stops on a checkbox, and Space or Enter flips it. Escape changes nothing.
  A press on another cell saves, and so does focus that goes elsewhere on the
  page. An edit that changed nothing writes nothing.
- Text that the column cannot parse is never saved and never dropped by a move:
  the editor marks it, and stays open with it until it is mended or cancelled. A
  move, a press or a command that would save it is refused with `editUnparsed`.
- An edit whose row is collapsed or leaves the data is saved, but for text that
  cannot be parsed.
- Commands, each also a method of the runtime: `openEdit(start, at?)` opens the
  editor of the cursor's cell or of the cell `at`;
  `reportEditValue(editId, report)` says what an editor holds;
  `commitEdit(editId, value?, then?)` saves and moves the cursor as `then` says;
  `cancelEdit(editId)` ends the edit and writes nothing. New refusals are
  `notEditable`, `staleEdit` and `editUnparsed`. So a host can also edit without
  an editor of the grid's.
- `press` has a new field, `isDouble`, and `pressKey` a new value of
  `pressedOn`, `"editor"`. A host's `interceptKey` is not asked about a key
  pressed in an editor.
- A cell's view has `isEditable`, and `edit`: `{ editId, start }` while its
  editor is open. The grid's `hasUnfinishedWrites` is true while an edit is
  open.
- A `dom` notice can carry the request `{ kind: "focusCellEditor" }`. A renderer
  that switches on `DomRequest.kind` needs a case for it.
- In React a cell has `data-editable` or `aria-readonly`, and `data-editing`
  while its editor is open.

For a host's own editor, a component that is given `CellEditorProps`:

- It has no blur handler: the grid ends the edit. It reports each change with
  `setValue`, or with the new `setUnparsed` when its text is not a value.
- A list that it draws outside the cell carries `editorListAttributes()`, so
  that focus going into it does not end the edit.
- `isTabOwner` is gone: Tab always leaves the cell.

A percentage column reads the text `40` as 0.4, which it shows as 40%. Before,
it was stored as 40.
