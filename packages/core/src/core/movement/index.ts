// Public entry point for `core/movement`. Re-exports cursor navigation and
// level visibility queries as flat functions.

export { cursorLocationOnRow, wrappedCursorMove, type CursorMove } from "./movement";
export { areDetailsShownUnder, isLevelShown } from "./shown-levels";
