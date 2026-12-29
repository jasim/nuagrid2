// The range of highlighted cells, worked out from its two ends each time it is
// asked for. The cursor holds both: the cell it is on, and `Cursor.rangeStart`.
//
// `requests` and `selectors` both read the range, and the import matrix lets
// `selectors` read neither `movement` nor `requests`, so it is a module of its own.

import type { CellLocation } from "../cursor";
import type { ColId, LevelPath, NavigationDirection, RowId } from "../shared";
import type { DraftGridState } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** A rectangle of cells in one level. */
export type CellRange = {
  readonly path: LevelPath;
  /** Position of its first row among the listed rows of `path`. */
  readonly from: number;
  /** Position after that of its last row. */
  readonly to: number;
  /** Its columns, in schema order. */
  readonly colIds: readonly ColId[];
};

/** A cell of the range with the value it shows. */
export type CellInRange = { readonly rowId: RowId; readonly colId: ColId; readonly value: unknown };

// ============================================================================
// Reads
// ============================================================================

/** Returns the range between `Cursor.rangeStart` and the cursor, the cursor's cell alone when there is no range, or `null` when the cursor is on no cell. */
export function cellRangeOf(state: StateOfRange): CellRange | null {
  throw new Error("cellRangeOf is not built yet");
}

/** Returns the cells of the range that `isCellEditable` allows. The blank row has none, because it is not a row yet. */
export function editableCellsOfRange(state: StateOfRange): readonly CellInRange[] {
  throw new Error("editableCellsOfRange is not built yet");
}

/**
 * Returns where the end of the range at `at` goes for `direction`. It stays in
 * its level and stops at the edges. `pageRowCount` is how many rows `pageUp` and
 * `pageDown` go by.
 */
export function rangeEndInDirection(
  state: StateOfRange,
  at: CellLocation,
  direction: NavigationDirection,
  pageRowCount: number,
): CellLocation {
  throw new Error("rangeEndInDirection is not built yet");
}

// ============================================================================
// Internal
// ============================================================================

/** The fields of the state that a range is worked out from. */
type StateOfRange = Pick<DraftGridState, "cursor" | "openLevels" | "rowsByLevel" | "writableLevelNames">;
