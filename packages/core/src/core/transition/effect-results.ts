// Handlers for results reported by running effects.
//
// Effect results are never refused: stale tickets are filtered out in
// `transition.ts` before dispatch, and failures are recorded in state or
// surfaced as notices. `dispatchEffectResult` narrows each result to its
// effect kind once at the boundary so every `on*` handler receives typed data.

import { fetchFailed, fetchLanded, openSync, rowsChangedOutside } from "../data-sync";
import type { GridEffect, GridResult, ResultOf } from "../effects";
import { displayedRow, withNodes } from "../level-rows";
import {
  adapterAttached,
  adapterFailed,
  adapterWanted,
  canExpandDetails,
  followRows,
  levelAt,
  levelInfo,
  type LevelInfo,
} from "../levels";
import type { GridPath } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
import type { GridState } from "./grid-state";

/** Route an active effect's result to its handler. The shell pairs each effect with its own result type. */
export function dispatchEffectResult(state: GridState, effect: GridEffect, result: GridResult): GridDraftResult {
  if (effect.kind === "outsideChanges") {
    const report = result as ResultOf["outsideChanges"];
    return report.kind === "failed"
      ? onOutsideChangesFailed(state, asError(report.error))
      : onRowsChangedOutside(state, report.path);
  }

  const level = levelInfo(state.levels, effect.level)!;
  switch (effect.kind) {
    case "level": {
      const report = result as ResultOf["level"];
      return report.kind === "failed"
        ? onLevelAttachFailed(state, level, asError(report.error))
        : onLevelAttached(state, level);
    }
    case "fetch": {
      const report = result as ResultOf["fetch"];
      return report.kind === "failed"
        ? onRowsFetchFailed(state, level, asError(report.error))
        : onRowsFetched(state, level, report.nodes);
    }
  }
}

// -- Effect-result handlers --

/** The adapter's side of a level is ready, so its rows can now be fetched. */
function onLevelAttached(state: GridState, level: LevelInfo): GridDraftResult {
  if (level.adapter.is !== "pending") return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.updateLevels((levels) => adapterAttached(levels, level.id));
  draft.updateSync(level.id, (sync) => openSync(sync, level.path));
  return draft.finish();
}

function onLevelAttachFailed(state: GridState, level: LevelInfo, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateLevels((levels) => adapterFailed(levels, level.id, error));
  return draft.finish();
}

/** A level's fetch finished. Rows the grid cannot show fail the fetch just as an adapter error does. */
function onRowsFetched(state: GridState, level: LevelInfo, nodes: unknown): GridDraftResult {
  const parsed = withNodes(state.rows.get(level.id)!, level.path, nodes);
  if (!parsed.ok) return onRowsFetchFailed(state, level, parsed.error);

  const draft = createGridDraft(state);
  draft.updateSync(level.id, (sync) => fetchLanded(sync, level.path));

  if (parsed.change !== null) {
    draft.setRows(level.id, parsed.rows, parsed.change);
    draft.updateLevels((levels) =>
      followRows(levels, level.id, parsed.change!, (rowId) => {
        const row = displayedRow(parsed.rows, rowId);
        return row !== undefined && canExpandDetails(levels, level.id, row);
      }),
    );
  }

  return draft.finish();
}

function onRowsFetchFailed(state: GridState, level: LevelInfo, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateSync(level.id, (sync) => fetchFailed(sync, level.path, error));
  return draft.finish();
}

/** The host reported that a level's rows changed outside the grid. */
function onRowsChangedOutside(state: GridState, path: GridPath): GridDraftResult {
  const level = levelAt(state.levels, path);
  if (!level) return { state, changes: [] };

  const draft = createGridDraft(state);
  if (level.adapter.is === "failed") {
    draft.updateLevels((levels) => adapterWanted(levels, level.id));
  } else {
    draft.updateSync(level.id, (sync) => rowsChangedOutside(sync, level.path));
  }
  return draft.finish();
}

function onOutsideChangesFailed(state: GridState, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.recordChange({ from: "host", error });
  return draft.finish();
}

/** An adapter may throw or reject with anything. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error("The rows could not be fetched", { cause: thrown });
}
