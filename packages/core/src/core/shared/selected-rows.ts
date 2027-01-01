// The rows that the user or the host selected, in any level of the grid.
//
// They are kept by level, so that what happens in one level costs nothing for
// the rows selected in another: a level that opens while every order is
// selected goes through none of the orders, and a level's header reads the
// count of its own level. The rows of a level are in no order here, because
// that is known to `ListedRows` and changes with a sort.
//
// Which rows can be selected, and that a selected row is listed in a shown
// level, is the business of `GridDraft` and the commands, not of this module.
//
// Example usage:
//
//   let selected = SelectedRows.NONE;
//   selected = SelectedRows.setRowsSelected(selected, [order1, order2], true);
//   SelectedRows.isSelected(selected, order1); // true
//   SelectedRows.count(selected, ordersPath); // 2

import type { LevelPath } from "./level-path";
import { PersistentMap } from "./persistent-map";
import { levelPath, type RowId } from "./row-id";

// ============================================================================
// Types
// ============================================================================

/** Immutable set of selected rows. Read and update it only through the exported functions in this module. */
export type SelectedRows = {
  /** The selected rows by the path of their level. A level with none has no entry. */
  readonly rowIdsByPath: PersistentMap<LevelPath, PersistentMap<RowId, true>>;
};

// ============================================================================
// Constructors
// ============================================================================

/** No row is selected. */
export const NONE: SelectedRows = { rowIdsByPath: PersistentMap.empty() };

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when `rowId` is selected. */
export function isSelected({ rowIdsByPath }: SelectedRows, rowId: RowId): boolean {
  return rowIdsByPath.get(levelPath(rowId))?.has(rowId) ?? false;
}

/** Returns how many rows of the level at `path` are selected, or of the whole grid when `path` is `null`, which goes over the levels that have a selected row. */
export function count({ rowIdsByPath }: SelectedRows, path: LevelPath | null): number {
  if (path !== null) return rowIdsByPath.get(path)?.size ?? 0;
  let total = 0;
  rowIdsByPath.forEach((rowIds) => (total += rowIds.size));
  return total;
}

/** Returns the levels that have a selected row, in no particular order. */
export function paths({ rowIdsByPath }: SelectedRows): readonly LevelPath[] {
  const found: LevelPath[] = [];
  rowIdsByPath.forEach((_, path) => found.push(path));
  return found;
}

/** Returns every selected row of the level at `path`, in no particular order. */
export function rowIdsIn({ rowIdsByPath }: SelectedRows, path: LevelPath): readonly RowId[] {
  const found: RowId[] = [];
  rowIdsByPath.get(path)?.forEach((_, rowId) => found.push(rowId));
  return found;
}

/** Returns every selected row of the grid, those of one level together and otherwise in no particular order. */
export function everyRowId(selectedRows: SelectedRows): readonly RowId[] {
  return paths(selectedRows).flatMap((path) => rowIdsIn(selectedRows, path));
}

// ============================================================================
// Updates
// ============================================================================

/** Selects or deselects each of `rowIds`, which may be of several levels, and leaves the other rows as they are. */
export function setRowsSelected(
  selectedRows: SelectedRows,
  rowIds: readonly RowId[],
  areSelected: boolean,
): SelectedRows {
  const changedByPath = new Map<LevelPath, PersistentMap<RowId, true>>();
  for (const rowId of rowIds) {
    const path = levelPath(rowId);
    const before = changedByPath.get(path) ?? selectedRows.rowIdsByPath.get(path) ?? NO_ROW_IDS;
    changedByPath.set(path, areSelected ? before.set(rowId, true) : before.delete(rowId));
  }
  let { rowIdsByPath } = selectedRows;
  changedByPath.forEach((changed, path) => {
    rowIdsByPath = changed.size === 0 ? rowIdsByPath.delete(path) : rowIdsByPath.set(path, changed);
  });
  return { rowIdsByPath };
}

// ============================================================================
// Internal
// ============================================================================

const NO_ROW_IDS: PersistentMap<RowId, true> = PersistentMap.empty();
