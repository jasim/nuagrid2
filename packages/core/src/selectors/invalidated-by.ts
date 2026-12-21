// Maps each `GridChange` to the topics whose snapshots may have changed.
// Kept beside the selectors so every field a selector reads is covered here.

import type { CursorChange, CursorLocation } from "../core/cursor";
import { LevelPath, RowId, type RowsChange } from "../core/shared";
import type { GridChange } from "../core/transition";
import { tabStopWithoutCursor, topics, type SelectorState } from "./select";
import { of, type Invalidation } from "./invalidation";
import { topicSets, type Topic, type TopicSet } from "./topics";

/**
 * Returns the topics and topic sets whose snapshots may have changed due to
 * `changes`. `after` is only read when the cursor enters or leaves `{ at: "none" }`,
 * to find the fallback tab-stop cell.
 */
export function invalidatedBy(changes: readonly GridChange[], after: Pick<SelectorState, "openLevels" | "rowsByLevel">): Invalidation {
  const found: (Topic | TopicSet)[] = [];
  // Deduplicates row invalidations when multiple changes affect the same row's details.
  const invalidatedRows = new Set<RowId>();
  const invalidateRow = (rowId: RowId) => {
    if (invalidatedRows.has(rowId)) return;
    invalidatedRows.add(rowId);
    found.push(topics.row(rowId));
  };
  for (const each of changes) found.push(...scopesOfChange(each, invalidateRow, after));
  if (changes.some((each) => each.kind === "levels")) found.push(topics.openLevels());
  return of(found);
}

/**
 * Returns the topics and topic sets invalidated by a single `change`.
 * Rows whose detail-expansion state may have changed are passed to
 * `invalidateRow` so each row is invalidated at most once.
 */
function scopesOfChange(
  change: GridChange,
  invalidateRow: (rowId: RowId) => void,
  after: Pick<SelectorState, "openLevels" | "rowsByLevel">,
): readonly (Topic | TopicSet)[] {
  switch (change.kind) {
    case "sync":
      return [topics.level(change.path)];
    case "rows":
      return scopesOfRowsChange(change.path, change.change);
    case "levels": {
      // When a detail level opens, invalidate its parent row so `row.details` updates.
      // When one closes, the parent row is either removed or invalidated by the row change that closed it.
      const above = change.change.kind === "opened" ? LevelPath.parent(change.path) : null;
      if (above) invalidateRow(RowId.createForEntity(above.parent, above.parentRowKey));
      return [topicSets.allOfLevel(change.path)];
    }
    case "detailsExpansion":
      // Detail expansion may have changed for specific rows, one level, or all levels.
      if (change.rowIds === "all") return [change.path === null ? topicSets.allLevels() : topicSets.allOfLevel(change.path)];
      change.rowIds.forEach(invalidateRow);
      return [];
    case "cursor":
      return scopesOfCursorChange(change.change, after);
    case "disposed":
      // Disposing unmounts the whole grid via the root `grid` topic.
      return [topics.grid()];
    case "hostError":
      return [];
  }
}

/** Returns the topics and topic sets invalidated by a change to a level's rows. */
function scopesOfRowsChange(path: LevelPath, change: RowsChange): readonly (Topic | TopicSet)[] {
  // Adding, removing, or reordering rows changes the count and indices, so invalidate the whole level.
  if (change.kind === "sequence" || change.rowIds === "all") return [topicSets.allOfLevel(path)];
  return [
    topics.listedRows(path),
    ...change.rowIds.flatMap((rowId) => [topics.row(rowId), topics.rowValues(rowId), topicSets.cellsOfRow(rowId)]),
  ];
}

/**
 * Returns the topics invalidated by a cursor move:
 * - `topics.cursor()` (the cursor location itself)
 * - the previous and next cursor targets (only those two cells for a cell-to-cell
 *   move, or the row topic for a whole-row cursor)
 * - when entering or leaving `{ at: "none" }`, the fallback tab-stop cell
 *   (`tabStopWithoutCursor`), because its `isTabStop` flag changes. (If a row
 *   update moved that fallback cell, the row change already invalidates the level.)
 */
function scopesOfCursorChange(change: CursorChange, after: Pick<SelectorState, "openLevels" | "rowsByLevel">): readonly Topic[] {
  const invalidated = [topics.cursor(), ...scopesOfLocation(change.from), ...scopesOfLocation(change.to)];
  if ((change.from.at === "none") === (change.to.at === "none")) return invalidated;
  const tabStop = tabStopWithoutCursor(after);
  return tabStop ? [...invalidated, topics.cell(tabStop.rowId, tabStop.colId)] : invalidated;
}

/** Returns the cell or row topic whose `isCursor` / `isTabStop` flags depend on `location`. */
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
