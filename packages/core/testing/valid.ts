// The rules a state must keep, written a second time as one plain check over a
// whole state, for tests (the proposal's `valid`). A failure means a module or
// `transition` has a bug. The product never calls it and nothing branches on its
// answer. It costs as much as there are levels, effects and rows of shown levels,
// which only a test may.
//
// It reads each module through its exported functions, never through the fields
// of the module's type, so it does not repeat how a module keeps its data.
// What those functions cannot say it does not check: Data sync lists no levels,
// so a load that no open level owns is not seen. Rule 2 is what can be seen of
// Data sync: every open level has a load.
//
// It never throws on a state that breaks a rule: it says which.

import { Cursor } from "../src/core/cursor";
import { allEffects } from "../src/core/effects";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import {
  capabilitiesFor,
  Expansion,
  isCellEditable,
  LevelPath,
  RowId,
  rowKindOf,
  type PendingWrites,
} from "../src/core/shared";
import type { GridState } from "../src/core/transition";

const NOTHING_PENDING: PendingWrites = { cells: new Map(), removes: new Map(), drafts: [] };

/** Empty when `state` is valid, otherwise a sentence for each rule it breaks, naming the level or row. */
export function brokenRules(state: GridState): readonly string[] {
  const { openLevels, rowsByLevel, sync, detailsExpansion } = state;
  const broken: string[] = [];
  const paths = OpenLevels.paths(openLevels);
  const expansion = { isExpanded: (rowId: RowId) => Expansion.isExpanded(detailsExpansion, rowId) };

  // 1. Each open level has listed rows, and nothing else does.
  for (const path of paths) {
    if (!rowsByLevel.has(path)) broken.push(`Level ${path} is open but has no listed rows.`);
  }
  rowsByLevel.forEach((_rows, path) => {
    if (!OpenLevels.isOpen(openLevels, path)) broken.push(`Level ${path} has listed rows but is not open.`);
  });

  for (const path of paths) {
    // 2. Data sync holds a load for every open level.
    if (DataSync.loadAt(sync, DataSync.topListOf(path)) === undefined)
      broken.push(`Level ${path} is open but has no load in data sync.`);

    // 3. Every level but the root is under a row that is listed in its parent and can have details. The row may be collapsed: the level is then hidden.
    const above = LevelPath.parent(path);
    if (above !== null) {
      const parent = above.parentPath;
      // A parent with no listed rows is rule 1's to name; here its row is then one it does not list.
      const parentRows = rowsByLevel.get(parent);
      const row = parentRows && ListedRows.byId(parentRows, RowId.createForEntity(parent, above.parentRowKey));
      if (!OpenLevels.isOpen(openLevels, parent)) broken.push(`Level ${path} is open but the level above it is not.`);
      else if (!row)
        broken.push(`Level ${path} is under row "${above.parentRowKey}", which the level above does not list.`);
      else if (!OpenLevels.canExpandDetails(openLevels, parent, row.kind))
        broken.push(`Level ${path} is under row "${above.parentRowKey}", which cannot have details.`);
    }

    // 7. A shown level that is stale has a fetch out: asking for what is stale in it finds nothing to do.
    if (OpenLevels.isShown(openLevels, path, expansion) && DataSync.fetchStale(sync, path).sync !== sync) {
      broken.push(`Level ${path} is shown and stale but has no fetch out.`);
    }
  }

  // 8. Every row of a shown level that can have details and is expanded has them.
  for (const path of paths) {
    const rows = rowsByLevel.get(path);
    if (!rows || !OpenLevels.isShown(openLevels, path, expansion)) continue;
    for (const row of ListedRows.between(rows, 0, ListedRows.count(rows))) {
      if (!OpenLevels.canExpandDetails(openLevels, path, row.kind) || !expansion.isExpanded(row.id)) continue;
      if (OpenLevels.detailsOf(openLevels, row.id).length === 0)
        broken.push(
          `Row "${RowId.rowKey(row.id)}" of shown level ${path} is expanded but has no levels open under it.`,
        );
    }
  }

  // 9. Each row is read as its own row with the level's pending writes in it, and its cells are marked as those stand.
  // The own rows are what is listed with nothing pending: every row is named, so that one that should have been made again shows. A row with nothing pending is its own, the same object.
  for (const path of paths) {
    const rows = rowsByLevel.get(path);
    if (!rows) continue;
    const pending = DataSync.pendingAt(sync, path);
    const rowKeys = new Set(ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => RowId.rowKey(id)));
    const { rows: ownRows } = ListedRows.replacePending(rows, NOTHING_PENDING, rowKeys);
    const colIds = OpenLevels.columnsOf(openLevels, path).map((column) => column.id);
    for (const { id, values } of ListedRows.between(ownRows, 0, ListedRows.count(ownRows))) {
      const cells = pending.cells.get(RowId.rowKey(id));
      const row = `Row "${RowId.rowKey(id)}" of level ${path}`;
      const node = ListedRows.nodeById(rows, id);
      if (!cells && node !== ListedRows.nodeById(ownRows, id))
        broken.push(`${row} has no pending write but is not read as its own row.`);
      for (const colId of new Set([...Object.keys(values), ...colIds])) {
        const written = cells?.get(colId);
        if (!Object.is(node?.values[colId], written ? written.value : values[colId]))
          broken.push(`${row} is read with another value in "${colId}" than its own and pending ones give.`);
        const kept = ListedRows.pendingCellAt(rows, id, colId);
        if (kept?.writeId !== written?.writeId || kept?.state !== written?.state)
          broken.push(`${row} is marked in "${colId}" otherwise than its write stands.`);
      }
    }
  }

  // 4. A fetch is out only for a level that is open.
  state.effects.forEach((effect) => {
    if (effect.kind !== "fetch") return;
    if (!OpenLevels.isOpen(openLevels, effect.path))
      broken.push(`A fetch is out for level ${effect.path}, which is not open.`);
  });

  // 5. The cursor is nowhere, or on a row listed in a shown level, whose kind holds it as it is (on a cell or on the
  // whole row), and on a cell in a column that level has. So a grid that has ended has no cursor.
  const cursor = Cursor.locationOf(state.cursor);
  if (cursor.at !== "none") {
    const path = RowId.levelPath(cursor.rowId);
    const rows = rowsByLevel.get(path);
    const node = rows && ListedRows.nodeById(rows, cursor.rowId);
    const holds = node && capabilitiesFor(rowKindOf(node)).cursor;
    const row = `The cursor is on row "${RowId.rowKey(cursor.rowId)}" of level ${path}`;
    if (!node) broken.push(`${row}, which it does not list.`);
    else if (!OpenLevels.isShown(openLevels, path, expansion)) broken.push(`${row}, which is hidden.`);
    else if (holds === "none" || (cursor.at === "row" && holds !== "cellAndRow"))
      broken.push(`${row}, whose kind does not hold it there.`);
    else if (
      cursor.at === "cell" &&
      !OpenLevels.columnsOf(openLevels, path).some((column) => column.id === cursor.colId)
    )
      broken.push(`${row}, in column "${cursor.colId}", which the level does not have.`);
  }

  // 6. An edit is on the cursor's cell, which the user can edit.
  if (Cursor.editOf(state.cursor) !== null) {
    const path = cursor.at === "cell" ? RowId.levelPath(cursor.rowId) : undefined;
    const rows = path && rowsByLevel.get(path);
    const node = cursor.at === "cell" && rows ? ListedRows.nodeById(rows, cursor.rowId) : undefined;
    const column =
      cursor.at === "cell" && path !== undefined
        ? OpenLevels.columnsOf(openLevels, path).find(({ id }) => id === cursor.colId)
        : undefined;
    const isEditable =
      path !== undefined &&
      node !== undefined &&
      column !== undefined &&
      isCellEditable(rowKindOf(node), column, state.writableLevelNames.includes(LevelPath.levelName(path)));
    if (!isEditable) broken.push(`An edit is open, and the cursor is not on a cell that can be edited.`);
  }

  // 7. A grid lists the effects its facts call for: none once it has ended.
  const wanted = allEffects(state);
  state.effects.forEach((_effect, ticket) => {
    if (!wanted.has(ticket)) broken.push(`Effect ${ticket} is listed but nothing calls for it.`);
  });
  wanted.forEach((_effect, ticket) => {
    if (!state.effects.has(ticket)) broken.push(`Effect ${ticket} is called for but not listed.`);
  });

  return broken;
}
