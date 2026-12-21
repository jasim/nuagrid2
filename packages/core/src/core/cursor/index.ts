// Cursor: where the user is in the grid. The only entry to this directory.
// Its functions are called as `Cursor.positionOf(cursor)`.

import type * as cursor from "./cursor";

export * as Cursor from "./cursor";
export type Cursor = cursor.Cursor;
export type { CursorChange, CursorPosition, CursorTransition, Landing, LandingRows, Placement } from "./cursor";
