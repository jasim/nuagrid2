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
  NextCursorRow,
  OpenedEdit,
  Placement,
  RowsAroundRemoval,
} from "./cursor";
