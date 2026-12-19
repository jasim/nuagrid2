// The rules a state must keep, written a second time as one plain check over a
// whole state, for tests (the proposal's `valid`). A failure means a module or
// `transition` has a bug. The product never calls it and nothing branches on its
// answer. It costs as much as there are levels and effects, which only a test may.
//
// It reads each module through its exported functions, never through the fields
// of the module's type, so it does not repeat how a module keeps its data.
// What those functions cannot say it does not check: Data sync lists no paths,
// so a load that no open level owns is not seen. Rule 2 is what can be seen of
// Data sync: a level has a load exactly when its data source level is received.
//
// It never throws on a state that breaks a rule: it says which.

import { allEffects, NO_EFFECTS } from "../src/core/effects";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import { LevelPath, RowId } from "../src/core/shared";
import type { GridState } from "../src/core/transition";

/** Empty when `state` is valid, otherwise a sentence for each rule it breaks, naming the level or row. */
export function brokenRules(state: GridState): readonly string[] {
  const { openLevels, rowsByLevel, sync } = state;
  const broken: string[] = [];
  const levelIds = OpenLevels.ids(openLevels);

  // 1. Each open level has listed rows, and nothing else does.
  for (const levelId of levelIds) {
    if (!rowsByLevel.has(levelId)) broken.push(`Level ${levelId} is open but has no listed rows.`);
  }
  rowsByLevel.forEach((_rows, levelId) => {
    if (!OpenLevels.byId(openLevels, levelId)) broken.push(`Level ${levelId} has listed rows but is not open.`);
  });

  for (const levelId of levelIds) {
    const level = OpenLevels.byId(openLevels, levelId)!;

    // 2. Data sync holds a load for a level exactly when its data source level is received.
    const hasLoad = DataSync.loadAt(sync, level.path) !== undefined;
    const isReceived = level.dataSourceLevelStatus.status === "received";
    if (isReceived && !hasLoad) broken.push(`Level ${levelId} has its data source level but no load in data sync.`);
    if (!isReceived && hasLoad) broken.push(`Level ${levelId} has a load in data sync before its data source level is received.`);

    // 3. Every level but the root is under a row that is listed in its parent, can have details, and is expanded.
    const above = LevelPath.parent(level.path);
    if (above !== null) {
      const parent = OpenLevels.at(openLevels, above.parent);
      // A parent with no listed rows is rule 1's to name; here its row is then one it does not list.
      const parentRows = parent && rowsByLevel.get(parent.id);
      const row = parentRows && ListedRows.byId(parentRows, RowId.createEntityRowId(above.parent, above.parentRowKey));
      if (!parent) broken.push(`Level ${levelId} is open but the level above it is not.`);
      else if (!row) broken.push(`Level ${levelId} is under row "${above.parentRowKey}", which level ${parent.id} does not list.`);
      else if (!OpenLevels.canExpandDetails(openLevels, parent.id, row))
        broken.push(`Level ${levelId} is under row "${above.parentRowKey}", which cannot have details.`);
      else if (OpenLevels.detailsOf(openLevels, parent.id, row.id) === null)
        broken.push(`Level ${levelId} is under row "${above.parentRowKey}", whose details are collapsed.`);
    }

    // 4. Going down by path and asking by id name the same level.
    const atPath = OpenLevels.at(openLevels, level.path);
    if (atPath?.id !== levelId)
      broken.push(`Level ${levelId} is not the level that the open levels find at its path (${atPath ? `level ${atPath.id}` : "none"}).`);
  }

  // 5. A fetch is out only for a level whose data source level is received.
  state.effects.forEach((effect) => {
    if (effect.kind !== "fetch") return;
    const status = OpenLevels.byId(openLevels, effect.levelId)?.dataSourceLevelStatus.status;
    if (status !== "received") broken.push(`A fetch is out for level ${effect.levelId}, whose data source level is ${status ?? "not open"}.`);
  });

  // 6. Nothing moves the cursor yet.
  if (state.cursor.at !== "none") broken.push("The cursor is not at none.");

  // 7. A live grid lists the effects its facts call for, and a grid that has ended lists none.
  const wanted = state.life === "disposed" ? NO_EFFECTS : allEffects(state);
  state.effects.forEach((_effect, ticket) => {
    if (!wanted.has(ticket)) broken.push(`Effect ${ticket} is listed but nothing calls for it.`);
  });
  wanted.forEach((_effect, ticket) => {
    if (!state.effects.has(ticket)) broken.push(`Effect ${ticket} is called for but not listed.`);
  });

  return broken;
}
