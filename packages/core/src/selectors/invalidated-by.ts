// Which topics may show something else after a change. The one table that
// says so, beside the selectors whose fields it must cover.

import type { Change } from "../core/transition";
import { topics } from "./select";
import { Invalidation, scopes, type TopicScope } from "./topics";

/**
 * Past this many rows, every topic of the level is named in their place. That
 * costs as much as the topics being watched, which is what is on screen, and
 * naming each row costs as much as the rows that changed.
 */
const MOST_ROWS_NAMED = 64;

export function invalidatedBy(changes: readonly Change[]): Invalidation {
  const found: TopicScope[] = [];
  let hasLevelsChange = false;
  for (const each of changes) {
    switch (each.kind) {
      case "sync":
        found.push(topics.level(each.level));
        break;
      case "rows": {
        const { level, change } = each;
        // A row that came or went changes the count, and may move any other.
        if (change.kind === "order" || change.rows.length > MOST_ROWS_NAMED) {
          found.push(scopes.levelAll(level));
          break;
        }
        found.push(topics.rows(level));
        for (const row of change.rows) {
          found.push(topics.row(level, row), topics.rowData(level, row), scopes.rowCells(level, row));
        }
        break;
      }
      case "levels": {
        const { level, change } = each;
        if (change.kind === "dataSourceLevel") found.push(topics.level(level));
        if (change.kind === "details") found.push(topics.row(level, change.row));
        // Nobody can be watching a level that has just opened, and the row it
        // opened under is named by the change that opened it.
        if (change.kind === "closed") found.push(scopes.levelAll(level));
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
  if (hasLevelsChange) found.push(topics.levels());
  return Invalidation.of(...found);
}
