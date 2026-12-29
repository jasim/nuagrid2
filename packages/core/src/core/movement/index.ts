// Public entry point for `core/movement`. Re-exports cursor navigation and
// the queries of which levels are shown and mounted as flat functions.

export { cursorLocationOnRow, wrappedCursorMove, type CursorMove } from "./movement";
export { isLevelMounted, isLevelShown, isRowMounted } from "./shown-levels";
