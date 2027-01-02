// The rules a state must keep, written a second time as one plain check over a
// whole state, for tests (the proposal's `valid`). A failure means a module or
// `transition` has a bug. The product never calls it and nothing branches on its
// answer. It costs as much as there are levels, effects and rows of mounted levels,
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
import { allEffects, type GridEffect } from "../src/core/effects";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import {
  capabilitiesFor,
  depthOf,
  canHighlightCellRange,
  Expansion,
  isCellEditable,
  isNodeBackedLevelRow,
  LevelPath,
  RowId,
  SelectedRows,
  type DraftRow,
  type LevelRow,
  type PendingWrites,
} from "../src/core/shared";
import type { GridState } from "../src/core/transition";

const NOTHING_PENDING: PendingWrites = { cells: new Map(), removes: new Map(), drafts: [] };

/** What a row is read from, which is the same object while the row is unchanged. */
const sourceOf = (row: LevelRow | undefined) => (row && "source" in row ? row.source : undefined);

/** Empty when `state` is valid, otherwise a sentence for each rule it breaks, naming the level or row. */
export function brokenRules(state: GridState): readonly string[] {
  const { openLevels, rowsByLevel, sync, detailsExpansion, rowExpansion } = state;
  const broken: string[] = [];
  const paths = OpenLevels.paths(openLevels);
  const isListed = (rowId: RowId) => {
    const rows = rowsByLevel.get(RowId.levelPath(rowId));
    return rows !== undefined && ListedRows.positionOf(rows, rowId) >= 0;
  };
  // The levels under a row are on screen when it is expanded and is there itself.
  const expansion = {
    areDetailsShownUnder: (rowId: RowId) => Expansion.isExpanded(detailsExpansion, rowId) && isListed(rowId),
  };
  // They are opened and fetched when the row is also at a position that the renderer mounts, which in a grid of
  // `mountedRows: "all"` is every position.
  const isAtMountedPosition = (rowId: RowId) => {
    const path = RowId.levelPath(rowId);
    const rows = rowsByLevel.get(path);
    if (!rows || !OpenLevels.isOpen(openLevels, path)) return false;
    const mountedRows = OpenLevels.mountedRowsOf(openLevels, path);
    const position = ListedRows.positionOf(rows, rowId);
    return mountedRows === "all" || (position >= mountedRows.from && position < mountedRows.to);
  };
  const mounted = {
    areDetailsShownUnder: (rowId: RowId) => expansion.areDetailsShownUnder(rowId) && isAtMountedPosition(rowId),
  };

  // 1. Each open level has listed rows, and nothing else does.
  for (const path of paths) {
    if (!rowsByLevel.has(path)) broken.push(`Level ${path} is open but has no listed rows.`);
  }
  rowsByLevel.forEach((_rows, path) => {
    if (!OpenLevels.isOpen(openLevels, path)) broken.push(`Level ${path} has listed rows but is not open.`);
  });

  for (const path of paths) {
    // 2. Data sync holds a load for every open level.
    if (DataSync.loadAt(sync, path) === undefined) broken.push(`Level ${path} is open but has no load in data sync.`);

    // 3. Every level but the root is under a row that its parent has and that can have details. The row may be collapsed, or hidden by one that is: the level is then hidden.
    const above = LevelPath.parent(path);
    if (above !== null) {
      const parent = above.parentPath;
      // A parent with no listed rows is rule 1's to name; here its row is then one it does not have.
      const parentRows = rowsByLevel.get(parent);
      const row = parentRows && ListedRows.byId(parentRows, RowId.createForEntity(parent, above.parentRowKey));
      if (!OpenLevels.isOpen(openLevels, parent)) broken.push(`Level ${path} is open but the level above it is not.`);
      else if (!row)
        broken.push(`Level ${path} is under row "${above.parentRowKey}", which the level above does not have.`);
      else if (!OpenLevels.canExpandDetails(openLevels, parent, row))
        broken.push(`Level ${path} is under row "${above.parentRowKey}", which cannot have details.`);
    }

    // 7. A mounted level that is stale has a fetch out: asking for what is stale in it finds nothing to do.
    if (OpenLevels.isShown(openLevels, path, mounted) && DataSync.fetchStale(sync, path).sync !== sync) {
      broken.push(`Level ${path} is mounted and stale but has no fetch out.`);
    }
  }

  // 8. Every mounted row of a mounted level that can have details and is expanded has them.
  for (const path of paths) {
    const rows = rowsByLevel.get(path);
    if (!rows || !OpenLevels.isShown(openLevels, path, mounted)) continue;
    for (const row of ListedRows.between(rows, 0, ListedRows.count(rows))) {
      if (!OpenLevels.canExpandDetails(openLevels, path, row) || !mounted.areDetailsShownUnder(row.id)) continue;
      if (OpenLevels.detailsOf(openLevels, row.id).length === 0)
        broken.push(
          `Row "${RowId.rowKey(row.id)}" of mounted level ${path} is expanded but has no levels open under it.`,
        );
    }
  }

  // 9. Each row is read as its own row with the level's pending writes in it, and it and its cells are marked as those stand.
  // The own rows are what is loaded with nothing pending, hidden ones too: every row is named, so that one that should have been made again shows. A row with nothing pending is its own, the same object.
  for (const path of paths) {
    const listedRows = rowsByLevel.get(path);
    if (!listedRows) continue;
    const rows = ListedRows.listEveryLoadedRow(listedRows);
    const pending = DataSync.pendingAt(sync, path);
    const rowKeys = new Set(ListedRows.between(rows, 0, ListedRows.count(rows)).map(({ id }) => RowId.rowKey(id)));
    const { rows: ownRows } = ListedRows.replacePending(rows, NOTHING_PENDING, rowKeys);
    const colIds = OpenLevels.columnsOf(openLevels, path).map((column) => column.id);
    for (const { id, values } of ListedRows.between(ownRows, 0, ListedRows.count(ownRows))) {
      const cells = pending.cells.get(RowId.rowKey(id));
      const row = `Row "${RowId.rowKey(id)}" of level ${path}`;
      const listed = ListedRows.byId(rows, id);
      if (!cells && sourceOf(listed) !== sourceOf(ListedRows.byId(ownRows, id)))
        broken.push(`${row} has no pending write but is not read as its own row.`);
      const remove = pending.removes.get(RowId.rowKey(id));
      const mark = ListedRows.pendingRowAt(rows, id);
      if (mark?.writeId !== remove?.writeId || mark?.state !== remove?.state)
        broken.push(`${row} is marked otherwise than its remove stands.`);
      for (const colId of new Set([...Object.keys(values), ...colIds])) {
        const written = cells?.get(colId);
        if (!Object.is(listed?.values[colId], written ? written.value : values[colId]))
          broken.push(`${row} is read with another value in "${colId}" than its own and pending ones give.`);
        const kept = ListedRows.pendingCellAt(rows, id, colId);
        if (kept?.writeId !== written?.writeId || kept?.state !== written?.state)
          broken.push(`${row} is marked in "${colId}" otherwise than its write stands.`);
      }
    }
  }

  // A `focusRow` waits only for a level that is shown, has no rows yet and has a fetch out, so its promise ends.
  const waitingMove = Cursor.waitingMoveOf(state.cursor);
  if (waitingMove !== null) {
    const { path } = waitingMove;
    const rows = rowsByLevel.get(path);
    if (!OpenLevels.isShown(openLevels, path, expansion) || !rows || ListedRows.isLoaded(rows))
      broken.push(`A focusRow waits for level ${path}, which is not shown or has its rows.`);
    if (!DataSync.fetchOut(sync, path)) broken.push(`A focusRow waits for level ${path}, which has no fetch out.`);
  }

  // 10. A level whose rows have come lists, below its own rows, each of its new rows once, as its write stands, and then its
  // entry row, where the schema and the data source let the level take new rows. On a page that is not the last it may list
  // none of the new rows instead. The summary and static rows at depth 0 that end the level,
  // such as a total, are below all of these. No two of its rows have one id.
  for (const path of paths) {
    const rows = rowsByLevel.get(path);
    if (!rows || !ListedRows.isLoaded(rows)) continue;
    const listed = ListedRows.between(rows, 0, ListedRows.count(rows));
    if (new Set(listed.map(({ id }) => id)).size !== listed.length)
      broken.push(`Two rows of level ${path} have the same id.`);
    const canCreateDrafts =
      OpenLevels.canCreateDrafts(openLevels, path) && state.writableLevelNames.includes(LevelPath.levelName(path));
    const newRows = listed.flatMap((row) => (row.kind === "draft" ? [row.source] : []));
    const page = ListedRows.page(rows);
    const mayListNoNewRows = page !== null && !page.isLast;
    const entryRows = newRows.filter(({ writeId }) => writeId === null);
    const areNewRowsListed = newRows.length > 0 || !mayListNoNewRows;
    if (areNewRowsListed && entryRows.length !== (canCreateDrafts ? 1 : 0))
      broken.push(
        `Level ${path} ${canCreateDrafts ? "takes" : "takes no"} new rows and has ${entryRows.length} entry rows.`,
      );
    const say = (drafts: readonly DraftRow[]) =>
      drafts.map(({ writeId, rowKey, values, state }) => JSON.stringify([writeId, rowKey, values, state])).join();
    const wanted = say([...DataSync.pendingAt(sync, path).drafts, ...entryRows]);
    if (areNewRowsListed && say(newRows) !== wanted)
      broken.push(`Level ${path} lists the new rows ${say(newRows)}, and has ${wanted}.`);
    const canCloseLevel = (row: LevelRow) =>
      (row.kind === "summary" || row.kind === "static") && depthOf(row.source) === 0;
    const firstNewRow = listed.findIndex(({ kind }) => kind === "draft");
    const belowNewRows = firstNewRow < 0 ? [] : listed.slice(firstNewRow + newRows.length);
    if (!belowNewRows.every(canCloseLevel)) broken.push(`Level ${path} lists a new row above one of its own.`);
    // Which rows end the level is for the data source to say, so the row that is listed only for the cursor is left out here:
    // in "a, Total, b" the total ends nothing, unless b is a row that the last answer left out. The generated answers have no
    // record below a summary or a static row, whose remove would leave that one above such a row.
    const answered = listed.filter(
      ({ id, kind }) => kind !== "draft" && RowId.rowKey(id) !== ListedRows.rowKeyListedForCursor(rows),
    );
    const firstClosing = answered.find((_, index) => answered.slice(index).every(canCloseLevel));
    if (firstClosing && !listed.slice(listed.indexOf(firstClosing)).every(canCloseLevel))
      broken.push(`Level ${path} lists a row below "${RowId.rowKey(firstClosing.id)}", which ends it.`);
  }

  // 11. A level lists the rows that a plain reading of the depths gives: each row, then, unless it is collapsed, those of the rows under it.
  for (const path of paths) {
    const rows = rowsByLevel.get(path);
    if (!rows) continue;
    const say = (each: readonly LevelRow[]) => each.map(({ id }) => RowId.rowKey(id)).join();
    const every = ListedRows.listEveryLoadedRow(rows);
    const wanted = say(
      rowsReadByDepth(ListedRows.between(every, 0, ListedRows.count(every)), (rowId) =>
        Expansion.isExpanded(rowExpansion, rowId),
      ),
    );
    const listed = say(ListedRows.between(rows, 0, ListedRows.count(rows)));
    if (listed !== wanted) broken.push(`Level ${path} lists ${listed}, and its depths give ${wanted}.`);
  }

  // 12. The row that a level lists only for the cursor is one of its own, and the cursor is on it or in a level under it.
  const cursorAt = Cursor.locationOf(state.cursor);
  const rowsToCursor = new Set<RowId>();
  for (
    let rowId = cursorAt.at === "none" ? null : cursorAt.rowId;
    rowId !== null;
    rowId = RowId.masterOf(RowId.levelPath(rowId))
  )
    rowsToCursor.add(rowId);
  for (const path of paths) {
    const rows = rowsByLevel.get(path);
    const rowKey = rows ? ListedRows.rowKeyListedForCursor(rows) : null;
    if (!rows || rowKey === null) continue;
    const row = ListedRows.byKey(rows, rowKey);
    if (!row || !isNodeBackedLevelRow(row))
      broken.push(`Level ${path} lists row "${rowKey}" for the cursor and has none.`);
    else if (!rowsToCursor.has(row.id))
      broken.push(`Level ${path} lists row "${rowKey}" for the cursor, which is not on it or under it.`);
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
    const listed = rows && ListedRows.byId(rows, cursor.rowId);
    const holds = listed && isListed(cursor.rowId) && capabilitiesFor(listed.kind).cursor;
    const row = `The cursor is on row "${RowId.rowKey(cursor.rowId)}" of level ${path}`;
    if (!holds) broken.push(`${row}, which it does not list.`);
    else if (!OpenLevels.isShown(openLevels, path, expansion)) broken.push(`${row}, which is hidden.`);
    else if (holds === "none" || (cursor.at === "row" && holds !== "cellAndRow"))
      broken.push(`${row}, whose kind does not hold it there.`);
    else if (
      cursor.at === "cell" &&
      !OpenLevels.columnsOf(openLevels, path).some((column) => column.id === cursor.colId)
    )
      broken.push(`${row}, in column "${cursor.colId}", which the level does not have.`);
  }

  // 13. The cell a range began at is of a row listed in the cursor's level, in a column that level has, and the cursor is on a cell.
  const rangeStart = Cursor.rangeStartOf(state.cursor);
  if (rangeStart !== null) {
    const path = RowId.levelPath(rangeStart.rowId);
    const cell = `The range began at column "${rangeStart.colId}" of row "${RowId.rowKey(rangeStart.rowId)}" of level ${path}`;
    if (!isListed(rangeStart.rowId)) broken.push(`${cell}, which is not listed.`);
    if (cursor.at !== "cell" || RowId.levelPath(cursor.rowId) !== path)
      broken.push(`${cell}, and the cursor is on no cell of that level.`);
    if (!OpenLevels.columnOf(openLevels, path, rangeStart.colId)) broken.push(`${cell}, which has no such column.`);
  }

  // 14. Every selected row is listed, in a level that is shown and whose rows can be selected.
  for (const rowId of SelectedRows.everyRowId(state.selectedRows)) {
    const path = RowId.levelPath(rowId);
    if (!isListed(rowId) || !OpenLevels.isShown(openLevels, path, expansion))
      broken.push(`Row "${RowId.rowKey(rowId)}" of level ${path} is selected, and is not listed in a shown level.`);
    if (!OpenLevels.areRowsSelectable(openLevels, path))
      broken.push(`Row "${RowId.rowKey(rowId)}" is selected, and no row of level ${path} can be.`);
  }

  // 15. No more is selected at once than the grid was created for.
  const selectedRowCount = SelectedRows.count(state.selectedRows, null);
  if (state.rowSelection === "single" && selectedRowCount > 1)
    broken.push(`${selectedRowCount} rows are selected in a grid of \`rowSelection: "single"\`.`);
  if (!canHighlightCellRange(state) && Cursor.rangeStartOf(state.cursor) !== null)
    broken.push("There is a range of cells in a grid that has none.");

  // 6. An edit is on the cursor's cell, which the user can edit.
  if (Cursor.editOf(state.cursor) !== null) {
    const path = cursor.at === "cell" ? RowId.levelPath(cursor.rowId) : undefined;
    const rows = path === undefined ? undefined : rowsByLevel.get(path);
    const row = cursor.at === "cell" && rows ? ListedRows.byId(rows, cursor.rowId) : undefined;
    const column =
      cursor.at === "cell" && path !== undefined
        ? OpenLevels.columnsOf(openLevels, path).find(({ id }) => id === cursor.colId)
        : undefined;
    const isEditable =
      path !== undefined &&
      row !== undefined &&
      column !== undefined &&
      rows !== undefined &&
      isCellEditable(
        row,
        column,
        state.writableLevelNames.includes(LevelPath.levelName(path)),
        ListedRows.isRowBeingSaved(rows, row.id),
      );
    if (!isEditable) broken.push(`An edit is open, and the cursor is not on a cell that can be edited.`);
  }

  // 7. A grid lists the effects its facts call for: none once it has ended. A fetch asks for what its level asks for now.
  const wanted = allEffects(state);
  state.effects.forEach((_effect, ticket) => {
    if (!wanted.has(ticket)) broken.push(`Effect ${ticket} is listed but nothing calls for it.`);
  });
  const say = (effect: GridEffect) => (effect.kind === "fetch" ? JSON.stringify([effect.query, effect.page]) : "");
  wanted.forEach((effect, ticket) => {
    const listed = state.effects.get(ticket);
    if (!listed) broken.push(`Effect ${ticket} is called for but not listed.`);
    else if (say(listed) !== say(effect))
      broken.push(`Effect ${ticket} asks for ${say(listed)}, and its level for ${say(effect)}.`);
  });

  return broken;
}

/** `rows` and what is under them, less what is under a collapsed one. */
function rowsReadByDepth(rows: readonly LevelRow[], isExpanded: (rowId: RowId) => boolean): readonly LevelRow[] {
  const depthOf = (row: LevelRow) => (isNodeBackedLevelRow(row) ? (row.source.depth ?? 0) : 0);
  const [first, ...rest] = rows;
  if (first === undefined) return [];
  const end = rest.findIndex((row) => depthOf(row) <= depthOf(first));
  const under = end === -1 ? rest : rest.slice(0, end);
  const isCollapsed = capabilitiesFor(first.kind).expansion !== "none" && !isExpanded(first.id);
  return [
    first,
    ...(isCollapsed ? [] : rowsReadByDepth(under, isExpanded)),
    ...rowsReadByDepth(rest.slice(under.length), isExpanded),
  ];
}
