// The rules a state must keep, written a second time as one plain check over a
// whole state, for tests (the proposal's `valid`). A failure means a module or
// `transition` has a bug. The product never calls it and nothing branches on its
// answer. It costs as much as there are levels and effects, which only a test may.
//
// It reads each module through its exported functions, never through the fields
// of the module's type, so it does not repeat how a module keeps its data.
// What those functions cannot say it does not check: Data sync lists no levels,
// so a load that no open level owns is not seen. Rule 2 is what can be seen of
// Data sync: every open level has a load, with a fetch out
// exactly while its status says one is.
//
// It never throws on a state that breaks a rule: it says which.

import { allEffects } from "../src/core/effects";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import { isFetching, LevelPath, RowId } from "../src/core/shared";
import type { GridState } from "../src/core/transition";

/** Empty when `state` is valid, otherwise a sentence for each rule it breaks, naming the level or row. */
export function brokenRules(state: GridState): readonly string[] {
  const { openLevels, rowsByLevel, sync } = state;
  const broken: string[] = [];
  const paths = OpenLevels.paths(openLevels);

  // 1. Each open level has listed rows, and nothing else does.
  for (const path of paths) {
    if (!rowsByLevel.has(path)) broken.push(`Level ${path} is open but has no listed rows.`);
  }
  rowsByLevel.forEach((_rows, path) => {
    if (!OpenLevels.isOpen(openLevels, path)) broken.push(`Level ${path} has listed rows but is not open.`);
  });

  for (const path of paths) {
    // 2. Data sync holds a load for every open level, with a fetch out exactly while it is fetching.
    const load = DataSync.loadAt(sync, path);
    if (load === undefined) broken.push(`Level ${path} is open but has no load in data sync.`);
    else if (isFetching(load) !== (load.out !== null))
      broken.push(`Level ${path} is ${load.status} in data sync, ${load.out ? "with" : "without"} a fetch out.`);

    // 3. Every level but the root is under a row that is listed in its parent, can have details, and is expanded.
    const above = LevelPath.parent(path);
    if (above !== null) {
      const parent = above.parent;
      // A parent with no listed rows is rule 1's to name; here its row is then one it does not list.
      const parentRows = rowsByLevel.get(parent);
      const row = parentRows && ListedRows.byId(parentRows, RowId.createForEntity(parent, above.parentRowKey));
      if (!OpenLevels.isOpen(openLevels, parent)) broken.push(`Level ${path} is open but the level above it is not.`);
      else if (!row) broken.push(`Level ${path} is under row "${above.parentRowKey}", which the level above does not list.`);
      else if (!OpenLevels.canExpandDetails(openLevels, parent, row.kind))
        broken.push(`Level ${path} is under row "${above.parentRowKey}", which cannot have details.`);
      else if (OpenLevels.detailsOf(openLevels, row.id) === null)
        broken.push(`Level ${path} is under row "${above.parentRowKey}", whose details are collapsed.`);
    }
  }

  // 4. A fetch is out only for a level that is open.
  state.effects.forEach((effect) => {
    if (effect.kind !== "fetch") return;
    if (!OpenLevels.isOpen(openLevels, effect.path)) broken.push(`A fetch is out for level ${effect.path}, which is not open.`);
  });

  // 5. Nothing moves the cursor yet.
  if (state.cursor.at !== "none") broken.push("The cursor is not at none.");

  // 6. A grid lists the effects its facts call for: none once it has ended.
  const wanted = allEffects(state);
  state.effects.forEach((_effect, ticket) => {
    if (!wanted.has(ticket)) broken.push(`Effect ${ticket} is listed but nothing calls for it.`);
  });
  wanted.forEach((_effect, ticket) => {
    if (!state.effects.has(ticket)) broken.push(`Effect ${ticket} is called for but not listed.`);
  });

  return broken;
}
