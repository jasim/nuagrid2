// Public entry point for `core/movement`. Re-exports cursor navigation and
// the queries of which levels are shown and mounted as flat functions.

export { cursorLocationOnRow, rowIdOfRunEnd, wrappedCursorMove, type CursorMove, type RunDirection } from "./movement";
export { isLevelMounted, isLevelShown, isRowMounted } from "./shown-levels";
