// Movement: where a move of the cursor leads, and which levels it can go into. The
// only entry to this directory.
// It owns no data type, so its functions keep flat names.

export { cursorLocationOnRow, wrappedCursorMove, type CursorMove } from "./movement";
export { areDetailsShownUnder, isLevelShown } from "./shown-levels";
