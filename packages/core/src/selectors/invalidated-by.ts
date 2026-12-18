// Which topics may show something else after a change. The one table that
// says so, beside the selectors whose fields it must cover.

import type { GridChange } from "../core/transition";
import { topics } from "./select";
import { topicSets, type Invalidation, type Topic, type TopicSet } from "./topics";

export function invalidatedBy(changes: readonly GridChange[]): Invalidation {
  const found: (Topic | TopicSet)[] = [];
  let hasLevelsChange = false;
  for (const each of changes) {
    switch (each.kind) {
      case "sync":
        found.push(topics.level(each.levelId));
        break;
      case "rows": {
        const { levelId, change } = each;
        // A row that came or went changes the count, and may move any other. To
        // name the whole level costs as much as what is watched of it.
        if (change.kind === "sequence" || change.rowIds === "all") {
          found.push(topicSets.allOfLevel(levelId));
          break;
        }
        found.push(topics.listedRows(levelId));
        for (const rowId of change.rowIds) {
          found.push(topics.row(levelId, rowId), topics.rowValues(levelId, rowId), topicSets.cellsOfRow(levelId, rowId));
        }
        break;
      }
      case "levels": {
        const { levelId, change } = each;
        if (change.kind === "dataSourceLevel") found.push(topics.level(levelId));
        if (change.kind === "details") found.push(topics.row(levelId, change.rowId));
        // Nobody can be watching a level that has just opened, and the row it
        // opened under is named by the change that opened it.
        if (change.kind === "closed") found.push(topicSets.allOfLevel(levelId));
        if (change.kind === "opened" || change.kind === "closed") hasLevelsChange = true;
        break;
      }
      case "disposed":
        // Every view ends with the grid. What draws this one takes down all the rest.
        found.push(topics.grid());
        break;
      case "hostError":
        break;
    }
  }
  if (hasLevelsChange) found.push(topics.openLevels());
  return found;
}
