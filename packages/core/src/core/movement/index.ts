// Movement: where a move of the cursor leads. The only entry to this directory.
// It owns no data type, so its functions keep flat names.

export { cursorLocationOnRow, cursorMoveInDirection, cursorMovePastEdge, type CursorMove } from "./movement";
