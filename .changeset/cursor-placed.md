---
"@strata/core": minor
---

The cursor can be placed: by the host with `moveCursor`, and by a press on a cell. The grid outlines the cursor's cell, or its whole row, and a host reads where it is from the `cursor` topic.

- Commands: `{ do: "moveCursor", to: { rowId, colId? } | null, focus?, scroll? }` puts the cursor on a cell, on the whole row when `colId` is left out, or nowhere with null. `{ do: "press", at: { rowId, colId } }` is what the grid sends when the primary pointer button goes down on a cell.
- The cursor stays where it can be seen. Collapsing a row above it, or Collapse All, puts it on the outermost collapsed row, in the column last used in that row's level. A refresh that drops its row puts it on the next row that is left, else the one before, else the row above the list; one that drops a row above it does the same in that row's list. Such a move takes no focus and scrolls nothing.
- Refusals: `levelHidden` (a row above is collapsed), `cannotHoldCursor` (the row's kind does not take the cursor) and `noSuchColumn`.
- The grid listens to the pointer once, on its outermost box. The expand chevron and a level's Retry button act when the pointer goes down on them, and have no handler of their own.
- Keyboard focus sits on the cursor's cell, the grid's one tab stop; with no cursor, the first cell of the first row is, and Tab arriving there places the cursor. A press or `moveCursor` takes focus, and `moveCursor` scrolls the cell into view unless it says `scroll: "keep"`. With `focus: "keep"`, and when a collapse or a refresh moves the cursor, focus stays with the cursor if it was on the cursor's cell, and otherwise stays where it is. The expand chevron is no longer a tab stop.
- `runtime.onDomRequest(listener)` hands a renderer the grid's `dom` notices (`DomNotice`: `focusCursor`, and `reveal` with the cursor's row and column), after the topics they came with. `<GridRoot>` registers one.
- `CellView.isTabStop` says which cell is the tab stop.

Breaking changes, with what to write instead:

- `RowView.cursorAt` is `RowView.isCursor`, true only for a cursor on the whole row; a cursor on a cell is that cell's `CellView.isCursor`.
- `LevelView.hasCursor`, `CellView.edit` and `CursorView.editId` are gone: nothing set them.
