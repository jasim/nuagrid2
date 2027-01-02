// Maps each `GridChange` to the topics whose snapshots may have changed.
// Kept beside the selectors so every field a selector reads is covered here.

import { rowsEnteringOrLeavingRange } from "../core/cell-range";
import type { CursorChange, CursorLocation } from "../core/cursor";
import type { SyncChange } from "../core/data-sync";
import { LevelPath, RowId, type RowsChange } from "../core/shared";
import type { DraftGridState, GridChange } from "../core/transition";
import { topics } from "./select";
import { create, type Invalidation } from "./invalidation";
import { topicSets, type Topic, type TopicSet } from "./topics";

// ============================================================================
// Reads
// ============================================================================

/** Returns the topics and topic sets whose snapshots may have changed due to `changes`, which led from `before` to `after`. */
export function invalidatedBy(
  before: DraftGridState,
  after: DraftGridState,
  changes: readonly GridChange[],
): Invalidation {
  const scopes: (Topic | TopicSet)[] = [];
  // Deduplicates row invalidations when multiple changes affect the same row's details.
  const invalidatedRowIds = new Set<RowId>();
  const invalidateRow = (rowId: RowId) => {
    if (invalidatedRowIds.has(rowId)) return;
    invalidatedRowIds.add(rowId);
    scopes.push(topics.row(rowId));
  };
  for (const each of changes) {
    if (each.kind === "cursor") scopes.push(...scopesOfCursorChange(before, after, each.change));
    else scopes.push(...scopesOfChange(each, invalidateRow));
  }
  if (changes.some((each) => each.kind === "levels")) scopes.push(topics.openLevels());
  return create(scopes);
}

// ============================================================================
// Internal
// ============================================================================

/**
 * Returns the topics and topic sets invalidated by a single `change` that is not one of the cursor.
 * Rows whose expansion state may have changed are passed to
 * `invalidateRow` so each row is invalidated at most once.
 */
function scopesOfChange(
  change: Exclude<GridChange, { kind: "cursor" }>,
  invalidateRow: (rowId: RowId) => void,
): readonly (Topic | TopicSet)[] {
  switch (change.kind) {
    case "sync":
      return scopesOfSyncChange(change.change);
    case "writes":
      return [topics.grid(), topics.failedWrites()];
    case "rows":
      return scopesOfRowsChange(change.path, change.change);
    case "levels": {
      // When a detail level opens, invalidate its parent row so `row.detailPaths` updates.
      // When one closes, the parent row is either removed or invalidated by the row change that closed it.
      const masterRowId = change.change.kind === "opened" ? RowId.masterOf(change.path) : null;
      if (masterRowId !== null) invalidateRow(masterRowId);
      return [topicSets.allOfLevel(change.path)];
    }
    case "detailsExpansion":
    case "rowExpansion":
      // Expansion may have changed for specific rows, one level, or all levels.
      if (change.rowIds === "all")
        return [change.path === null ? topicSets.allLevels() : topicSets.allOfLevel(change.path)];
      change.rowIds.forEach(invalidateRow);
      return [];
    case "rowsSelected":
      change.rowIds.forEach(invalidateRow);
      return [
        topics.selectedRows(),
        topics.selectedRowCount(null),
        ...Array.from(new Set(change.rowIds.map(RowId.levelPath)), topics.selectedRowCount),
      ];
    case "selectedRowsReordered":
      return [topics.selectedRows()];
    case "disposed":
      // Disposing unmounts the whole grid via the root `grid` topic.
      return [topics.grid()];
    // No view shows any of these: each only makes a notice.
    case "pagerReached":
    case "cellActivated":
    case "rowActivated":
    case "hostError":
      return [];
  }
}

/** Returns the topics invalidated by a change to what is fetched or saved. */
function scopesOfSyncChange(change: SyncChange): readonly Topic[] {
  switch (change.kind) {
    case "load":
      return [topics.level(change.path)];
    // No view shows which promises wait, nor an event.
    case "promiseEnded":
    case "event":
      return [];
  }
}

/** Returns the topics and topic sets invalidated by a change to a level's rows. */
function scopesOfRowsChange(path: LevelPath, change: RowsChange): readonly (Topic | TopicSet)[] {
  // Adding, removing, or reordering rows changes the count and indices, so invalidate the whole level and the positions of the range.
  if (change.kind === "sequence" || change.rowIds === "all") return [topicSets.allOfLevel(path), topics.cellRange()];
  return [
    topics.listedRows(path),
    ...change.rowIds.flatMap((rowId) => [topics.row(rowId), topics.rowValues(rowId), topicSets.cellsOfRow(rowId)]),
  ];
}

/**
 * Returns the topics invalidated by a cursor change. An edit that opened or
 * ended: its cell, and `topics.grid()`, whose `hasUnfinishedWrites` counts it.
 * A move, or a new id for the cursor's row:
 * - `topics.cursor()` (the cursor location itself)
 * - the previous and next cursor targets (only those two cells for a cell-to-cell
 *   move, or the row topic for a whole-row cursor)
 * - `topics.cellRange()`, which is the cursor's cell when there is no range
 *
 * A range that was made, changed or ended: the cells of the rows that came into it or left it.
 */
function scopesOfCursorChange(
  before: DraftGridState,
  after: DraftGridState,
  change: CursorChange,
): readonly (Topic | TopicSet)[] {
  switch (change.kind) {
    case "placed":
    case "rowRenamed":
      return [topics.cursor(), topics.cellRange(), ...scopesOfLocation(change.from), ...scopesOfLocation(change.to)];
    case "rangeChanged": {
      const rowIds = rowsEnteringOrLeavingRange(before, after, change.path);
      if (rowIds === "all") return [topics.cellRange(), topicSets.cellsOfLevel(change.path)];
      return [topics.cellRange(), ...rowIds.map(topicSets.cellsOfRow)];
    }
    case "editOpened":
    case "editEnded":
      return [topics.cell(change.rowId, change.colId), topics.grid()];
    // No view shows that a move waits.
    case "focusRowEnded":
      return [];
  }
}

/** Returns the cell or row topic whose `isCursor` depends on `location`. */
function scopesOfLocation(location: CursorLocation): readonly Topic[] {
  switch (location.at) {
    case "none":
      return [];
    case "row":
      return [topics.row(location.rowId)];
    case "cell":
      return [topics.cell(location.rowId, location.colId)];
  }
}
