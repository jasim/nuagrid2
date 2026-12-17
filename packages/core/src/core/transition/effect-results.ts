// Handlers for results reported by running effects.
//
// Effect results are never refused: stale tickets are filtered out in
// `transition.ts` before dispatch, and failures are recorded in state or
// surfaced as notices. `dispatchEffectResult` narrows each result to its
// effect kind once at the boundary so every `record*` handler receives typed data.

import { openLevelSync, rowsChangedOutside, rowsFetched, rowsFetchFailed } from "../data-sync";
import type { GridEffect, EffectResult, EffectResultOf } from "../effects";
import { displayedAmong, displayedRow, displayedRows, replaceNodes, rowCount } from "../level-rows";
import {
  canExpandDetails,
  dataSourceLevelFailed,
  dataSourceLevelReceived,
  followRows,
  levelAt,
  levelById,
  levelsUnder,
  requestDataSourceLevelAgain,
  type OpenLevel,
} from "../levels";
import type { OutsideRowsChange } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
import type { GridState } from "./grid-state";

/** Route an active effect's result to its handler. The shell pairs each effect with its own result type. */
export function dispatchEffectResult(state: GridState, effect: GridEffect, result: EffectResult): GridDraftResult {
  if (effect.kind === "outsideChanges") {
    const report = result as EffectResultOf["outsideChanges"];
    return report.kind === "failed"
      ? recordOutsideChangesFailed(state, asError(report.error))
      : recordRowsChangedOutside(state, report.change);
  }

  const level = levelById(state.openLevels, effect.levelId)!;
  switch (effect.kind) {
    case "dataSourceLevel": {
      const report = result as EffectResultOf["dataSourceLevel"];
      return report.kind === "failed"
        ? recordDataSourceLevelFailed(state, level, asError(report.error))
        : recordDataSourceLevelReceived(state, level);
    }
    case "fetch": {
      const report = result as EffectResultOf["fetch"];
      return report.kind === "failed"
        ? recordRowsFetchFailed(state, level, asError(report.error))
        : recordRowsFetched(state, level, report.nodes);
    }
  }
}

// -- Effect-result handlers --

/** The data source gave the `DataSourceLevel` of a level, so its rows can now be fetched. */
function recordDataSourceLevelReceived(state: GridState, level: OpenLevel): GridDraftResult {
  if (level.dataSourceLevelStatus.status !== "pending") return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.updateLevels((openLevels) => dataSourceLevelReceived(openLevels, level.id));
  draft.updateSync(level.id, (sync) => openLevelSync(sync, level.path));
  return draft.finish();
}

function recordDataSourceLevelFailed(state: GridState, level: OpenLevel, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateLevels((openLevels) => dataSourceLevelFailed(openLevels, level.id, error));
  return draft.finish();
}

/** A level's fetch finished. Rows the grid cannot show fail the fetch just as a data source error does. */
function recordRowsFetched(state: GridState, level: OpenLevel, nodes: unknown): GridDraftResult {
  const parsed = replaceNodes(state.rowsByLevel.get(level.id)!, nodes);
  if (!parsed.ok) return recordRowsFetchFailed(state, level, parsed.error);

  const draft = createGridDraft(state);
  draft.updateSync(level.id, (sync) => rowsFetched(sync, level.path));

  const { rows, change } = parsed;
  if (change !== null) draft.setRows(level.id, rows, change);
  // Other values alone leave each row with the levels it has.
  if (change?.kind === "order") {
    const shown = displayedRows(rows);
    draft.updateLevels((openLevels) =>
      followRows(openLevels, level.id, {
        rowCount: rowCount(shown),
        displayedAmong: (candidates) => displayedAmong(shown, candidates),
        canExpandDetails(rowId) {
          const row = displayedRow(shown, rowId);
          return row !== undefined && canExpandDetails(openLevels, level.id, row);
        },
      }),
    );
  }

  return draft.finish();
}

function recordRowsFetchFailed(state: GridState, level: OpenLevel, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateSync(level.id, (sync) => rowsFetchFailed(sync, level.path, error));
  return draft.finish();
}

/** The host reported that rows changed outside the grid: fetches again what is open where they did. */
function recordRowsChangedOutside(state: GridState, { path, changedUnder = [] }: OutsideRowsChange): GridDraftResult {
  const level = levelAt(state.openLevels, path);
  if (!level) return { state, changes: [] };

  const draft = createGridDraft(state);
  for (const { id, path, dataSourceLevelStatus } of [level, ...levelsUnder(state.openLevels, level.id, changedUnder)]) {
    if (dataSourceLevelStatus.status === "failed") {
      draft.updateLevels((openLevels) => requestDataSourceLevelAgain(openLevels, id));
    } else {
      draft.updateSync(id, (sync) => rowsChangedOutside(sync, path));
    }
  }
  return draft.finish();
}

function recordOutsideChangesFailed(state: GridState, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.recordChange({ kind: "hostError", error });
  return draft.finish();
}

/** A data source may throw or reject with anything. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error("The rows could not be fetched", { cause: thrown });
}
