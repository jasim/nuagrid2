---
"@strata/core": minor
---

The cursor can be placed: by the host with `moveCursor`, and by a press on a cell. The grid outlines the cursor's cell, or its whole row, and a host reads where it is from the `cursor` topic.

- Commands: `{ do: "moveCursor", to: { rowId, colId? } | null, focus?, scroll? }` puts the cursor on a cell, on the whole row when `colId` is left out, or nowhere with null. `{ do: "press", at: { rowId, colId } }` is what the grid sends when the primary pointer button goes down on a cell.
- Refusals: `levelHidden` (a row above is collapsed), `cannotHoldCursor` (the row's kind does not take the cursor) and `noSuchColumn`.
- The grid listens to the pointer once, on its outermost box. The expand chevron and a level's Retry button act when the pointer goes down on them, and have no handler of their own.

Breaking changes, with what to write instead:

- `RowView.cursorAt` is `RowView.isCursor`, true only for a cursor on the whole row; a cursor on a cell is that cell's `CellView.isCursor`.
- `LevelView.hasCursor`, `CellView.edit` and `CursorView.editId` are gone: nothing set them.
