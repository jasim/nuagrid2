// Public entry point for `core/cursor`. Re-exports the `Cursor` namespace and
// its public types.

import type * as cursor from "./cursor";

export * as Cursor from "./cursor";
export type Cursor = cursor.Cursor;
export type {
  CellLocation,
  CursorChange,
  CursorLocation,
  CursorTransition,
  Edit,
  EditReport,
  FocusRowOutcome,
  NextCursorRow,
  OpenedEdit,
  Placement,
  RowsAroundRemoval,
  WaitingMove,
} from "./cursor";
