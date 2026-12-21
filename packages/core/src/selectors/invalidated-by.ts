// Which topics may show something else after a change. The one table that
// says so, beside the selectors whose fields it must cover.

import { LevelPath, RowId, type RowsChange } from "../core/shared";
import type { GridChange } from "../core/transition";
import { topics } from "./select";
import { of, type Invalidation } from "./invalidation";
import { topicSets, type Topic, type TopicSet } from "./topics";

/** The topics, and sets of them, that may show something else after `changes`. */
export function invalidatedBy(changes: readonly GridChange[]): Invalidation {
  const found: (Topic | TopicSet)[] = [];
  let hasLevelsChange = false;
  // A row whose details changed, named once however many changes say so.
  const detailsChanged = new Set<RowId>();
  const nameRow = (rowId: RowId) => {
    if (detailsChanged.has(rowId)) return;
    detailsChanged.add(rowId);
    found.push(topics.row(rowId));
  };
  for (const each of changes) {
    switch (each.kind) {
      case "sync":
        found.push(topics.level(each.path));
        break;
      case "rows":
        found.push(...scopesOfRowsChange(each.path, each.change));
        break;
      case "levels": {
        found.push(topicSets.allOfLevel(each.path));
        hasLevelsChange = true;
        // The row it opened under lists it now. A row it closed under is gone, or named by the change that made it another kind.
        const above = each.change.kind === "opened" ? LevelPath.parent(each.path) : null;
        if (above) nameRow(RowId.createForEntity(above.parent, above.parentRowKey));
        break;
      }
      case "detailsExpansion":
        // Each row of a level, or of every level, may show its details or not.
        if (each.rowIds !== "all") each.rowIds.forEach(nameRow);
        else found.push(each.path === null ? topicSets.allLevels() : topicSets.allOfLevel(each.path));
        break;
      case "disposed":
        // Every view ends with the grid. What draws this one takes down all the rest.
        found.push(topics.grid());
        break;
      case "hostError":
        break;
    }
  }
  if (hasLevelsChange) found.push(topics.openLevels());
  return of(found);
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
