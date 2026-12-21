// Which topics may show something else after a change. The one table that
// says so, beside the selectors whose fields it must cover.

import type { CursorChange, CursorPosition } from "../core/cursor";
import { LevelPath, RowId, type RowsChange } from "../core/shared";
import type { GridChange } from "../core/transition";
import { tabStopWithoutCursor, topics, type SelectorState } from "./select";
import { of, type Invalidation } from "./invalidation";
import { topicSets, type Topic, type TopicSet } from "./topics";

/**
 * The topics, and sets of them, that may show something else after `changes`,
 * which made `after`. Only a move of the cursor from or to none reads `after`:
 * for the cell that holds the tab stop while there is no cursor.
 */
export function invalidatedBy(changes: readonly GridChange[], after: Pick<SelectorState, "openLevels" | "rowsByLevel">): Invalidation {
  const found: (Topic | TopicSet)[] = [];
  // A row whose details changed, named once however many changes say so.
  const detailsChanged = new Set<RowId>();
  const nameRow = (rowId: RowId) => {
    if (detailsChanged.has(rowId)) return;
    detailsChanged.add(rowId);
    found.push(topics.row(rowId));
  };
  for (const each of changes) found.push(...scopesOfChange(each, nameRow, after));
  if (changes.some((each) => each.kind === "levels")) found.push(topics.openLevels());
  return of(found);
}

/** What one change may show otherwise. A row whose details may show otherwise is handed to `nameRow`, which names each once. */
function scopesOfChange(
  change: GridChange,
  nameRow: (rowId: RowId) => void,
  after: Pick<SelectorState, "openLevels" | "rowsByLevel">,
): readonly (Topic | TopicSet)[] {
  switch (change.kind) {
    case "sync":
      return [topics.level(change.path)];
    case "rows":
      return scopesOfRowsChange(change.path, change.change);
    case "levels": {
      // The row it opened under lists it now. A row it closed under is gone, or named by the change that made it another kind.
      const above = change.change.kind === "opened" ? LevelPath.parent(change.path) : null;
      if (above) nameRow(RowId.createForEntity(above.parent, above.parentRowKey));
      return [topicSets.allOfLevel(change.path)];
    }
    case "detailsExpansion":
      // Each row of a level, or of every level, may show its details or not.
      if (change.rowIds === "all") return [change.path === null ? topicSets.allLevels() : topicSets.allOfLevel(change.path)];
      change.rowIds.forEach(nameRow);
      return [];
    case "cursor":
      return scopesOfCursorChange(change.change, after);
    case "disposed":
      // Every view ends with the grid. What draws this one takes down all the rest.
      return [topics.grid()];
    case "hostError":
      return [];
  }
}

/** What a change of a level's rows may show otherwise. */
function scopesOfRowsChange(path: LevelPath, change: RowsChange): readonly (Topic | TopicSet)[] {
  // A row that came or went changes the count, and may move any other. To
  // name the whole level costs as much as what is watched of it.
  if (change.kind === "sequence" || change.rowIds === "all") return [topicSets.allOfLevel(path)];
  return [
    topics.listedRows(path),
    ...change.rowIds.flatMap((rowId) => [topics.row(rowId), topics.rowValues(rowId), topicSets.cellsOfRow(rowId)]),
  ];
}

/**
 * What a move of the cursor may show otherwise: the host's read of it, and
 * the cell or the row it left and the one it came to. A move from cell to cell
 * names two cells and no row, so it redraws two cells. A move from or to none
 * also names the cell that holds the tab stop while there is no cursor. A
 * change of the rows that moves that cell names their whole level already.
 */
function scopesOfCursorChange(change: CursorChange, after: Pick<SelectorState, "openLevels" | "rowsByLevel">): readonly Topic[] {
  const named = [topics.cursor(), ...scopesOfPosition(change.from), ...scopesOfPosition(change.to)];
  if ((change.from.at === "none") === (change.to.at === "none")) return named;
  const tabStop = tabStopWithoutCursor(after);
  return tabStop ? [...named, topics.cell(tabStop.rowId, tabStop.colId)] : named;
}

/** The topic whose view says the cursor is at `position`: its cell, or its row for a cursor on the whole row. */
function scopesOfPosition(position: CursorPosition): readonly Topic[] {
  switch (position.at) {
    case "none":
      return [];
    case "row":
      return [topics.row(position.rowId)];
    case "cell":
      return [topics.cell(position.rowId, position.colId)];
  }
}
