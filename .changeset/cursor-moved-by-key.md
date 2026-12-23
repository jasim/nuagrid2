---
"@strata/core": minor
---

Added keyboard navigation for the cursor across nested levels and switched the
grid to a single outer tab stop.

- Added the
  `{ do: "pressKey", key, pressedOn, hasShift, hasControl, hasAlt, hasMeta, pageRowCount }`
  command so both the renderer and hosts can dispatch browser
  `KeyboardEvent.key` values. `pressedOn` is `"cursor"` when focus is on the
  cursor's cell or row, or `"grid"` when focus is on the outer container (where
  only movement keys apply). `pageRowCount` is the number of rows visible in the
  viewport for Page Down and Page Up. The reply sets `isConsumed: true` whenever
  the grid handles the key (even if the cursor does not move), so the renderer
  or host can call `preventDefault()`.
- Pressing ArrowDown or ArrowUp moves through rows in display order, stepping
  into expanded detail levels and back out, restoring the last-used column for
  each level, and wrapping between the last and first rows of the grid. Page
  Down and Page Up stop at the grid's edges. Ctrl or Cmd with Home, End,
  ArrowUp, or ArrowDown jumps to the grid's first or last row.
- Pressing ArrowRight, ArrowLeft, Home, or End moves horizontally along the
  current row. Tab and Shift+Tab step through every cell in the grid (or through
  rows when the cursor is on a whole row).
- Pressing Space or Enter on a cell whose column has
  `hasDetailsExpansionControl` (set automatically by
  `withDetailsExpansionControl`) toggles the row's detail levels. When the
  cursor is on a whole row, ArrowRight expands it and ArrowLeft collapses it.
- If no cursor is placed yet, pressing any movement key places the cursor on the
  grid's first focusable cell.
- Any unbound key or unsupported modifier combination does nothing and returns
  `isConsumed: false`, so the browser handles it normally.
- The grid's outer container is now its single tab stop (styled with
  `--nua-grid-focus-ring-width` and `--nua-grid-focus-ring-color` when focused).
  Pressing Tab from outside the grid focuses the outer container without placing
  a cursor; pressing a movement key then moves focus to the cursor's cell.
  Pressing Tab inside the grid moves between cells instead of leaving; pressing
  Escape moves focus back to the outer container (with `preventDefault()`, so an
  enclosing dialog stays open), and pressing Tab or Shift+Tab from the outer
  container leaves the grid. Pressing Escape on the outer container is not
  prevented, so it can close an enclosing dialog.
- A level's Retry button is also a tab stop, and pressing Enter or Space on it
  refetches the level. Interactive controls rendered by the host inside cells
  handle their own keys.
