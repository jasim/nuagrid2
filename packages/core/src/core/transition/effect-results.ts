// What an effect's result does to the draft, once checked.
//
// Effect results are never refused: `parseInput` drops a result whose effect
// the state no longer asks for, and failures are recorded in state or
// surfaced as notices. `dispatchEffectResult` narrows each result to its
// effect kind once at the boundary so every `record*` handler receives typed data.

import { DataSync, type SyncTransition } from "../data-sync";
import type { GridEffect, EffectResult, EffectResultOf } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { OutsideRowsChange, type LevelPath } from "../shared";
import { createGridDraft, type GridDraft, type GridDraftResult } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

/** Route an active effect's result to its handler. The shell pairs each effect with its own result type. */
export function dispatchEffectResult(state: DraftGridState, effect: GridEffect, result: EffectResult): GridDraftResult {
  if (effect.kind === "outsideChanges") {
    const report = result as EffectResultOf["outsideChanges"];
    return report.kind === "outsideChangesFailed"
      ? recordOutsideChangesFailed(state, asError(report.error))
      : recordRowsChangedOutside(state, report.change);
  }

  const { path } = effect;
  switch (effect.kind) {
    case "fetch": {
      const report = result as EffectResultOf["fetch"];
      return report.kind === "fetchFailed"
        ? recordRowsFetchFailed(state, path, asError(report.error))
        : recordRowsFetched(state, path, report.nodes);
    }
  }
}

// -- Effect-result handlers --

/** A level's fetch finished. Rows the grid cannot show fail the fetch just as a data source error does. */
function recordRowsFetched(state: DraftGridState, path: LevelPath, nodes: unknown): GridDraftResult {
  const parsed = ListedRows.replaceNodes(state.rowsByLevel.get(path)!, nodes);
  if (!parsed.ok) return recordRowsFetchFailed(state, path, parsed.error);

  const draft = createGridDraft(state);
  recordFetchAnswered(draft, path, (sync) => DataSync.rowsFetched(sync, path));

  const { rows, change } = parsed;
  if (change !== null) draft.setRows(path, rows, change);
  // Value-only row updates leave existing detail levels intact; sequence changes may add or remove rows, or change a row's kind.
  if (change?.kind === "sequence") draft.reconcileDetailLevels(path, "all");

  return draft.finish();
}

function recordRowsFetchFailed(state: DraftGridState, path: LevelPath, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  recordFetchAnswered(draft, path, (sync) => DataSync.rowsFetchFailed(sync, path, error));
  return draft.finish();
}

/**
 * Records, by `transitionSync`, that the level's fetch was answered, which ends
 * the promises that waited on it. When the level's rows changed while it was out,
 * they are fetched once more: now, or once the level is shown.
 */
function recordFetchAnswered(draft: GridDraft, path: LevelPath, transitionSync: (sync: DataSync) => SyncTransition): void {
  const wasOutdated = DataSync.isFetchOutdated(draft.current().sync, path);
  draft.updateSync(path, transitionSync);
  if (wasOutdated) draft.fetchWhenShown(path, (sync) => DataSync.refetch(sync, path));
}

/**
 * The host reported that rows changed outside the grid: fetches again what is
 * open where they did, or once it is shown. A `changedUnder` the grid cannot
 * read is a host error, and is read as "all" (`OutsideRowsChange.parse`).
 */
function recordRowsChangedOutside(state: DraftGridState, change: OutsideRowsChange): GridDraftResult {
  const { path, changedUnder, problem } = OutsideRowsChange.parse(change);
  const draft = createGridDraft(state);
  if (problem) draft.recordChange({ kind: "hostError", path: null, error: problem });
  if (!OpenLevels.isOpen(state.openLevels, path)) return draft.finish();

  for (const each of [path, ...OpenLevels.under(state.openLevels, path, changedUnder)]) {
    draft.fetchWhenShown(each, (sync) => DataSync.rowsChangedOutside(sync, each));
  }
  return draft.finish();
}

function recordOutsideChangesFailed(state: DraftGridState, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.recordChange({ kind: "hostError", path: null, error });
  return draft.finish();
}

/** A data source may throw or reject with anything. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error("The rows could not be fetched", { cause: thrown });
}
