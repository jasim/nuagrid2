// What an effect's result does to the draft, once checked.
//
// Effect results are never refused: `parseInput` drops a result whose effect
// the state no longer asks for, and failures are recorded in state or
// surfaced as notices. `dispatchEffectResult` narrows each result to its
// effect kind once at the boundary so every `record*` handler receives typed data.

import { DataSync } from "../data-sync";
import type { GridEffect, EffectResult, EffectResultOf } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { OutsideRowsChange, type LevelPath } from "../shared";
import { createGridDraft, type GridDraftTransition } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

/** Route an active effect's result to its handler. The shell pairs each effect with its own result type. */
export function dispatchEffectResult(
  state: DraftGridState,
  effect: GridEffect,
  result: EffectResult,
): GridDraftTransition {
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
    case "commit":
      return recordCommitAnswered(state, result as EffectResultOf["commit"]);
  }
}

// -- Effect-result handlers --

/**
 * A level's fetch finished. Rows the grid cannot show fail the fetch just as a
 * data source error does. The saves confirmed while it was out are put on its
 * rows, which may have been read before them.
 */
function recordRowsFetched(state: DraftGridState, path: LevelPath, nodes: unknown): GridDraftTransition {
  const savedMeanwhile = DataSync.fetchOut(state.sync, DataSync.topListOf(path))?.savedMeanwhile;
  const parsed = ListedRows.replaceNodes(state.rowsByLevel.get(path)!, nodes, savedMeanwhile);
  if (!parsed.ok) return recordRowsFetchFailed(state, path, parsed.error);

  const draft = createGridDraft(state);
  const { rows, change } = parsed;
  if (change !== null) draft.setRows(path, rows, change);
  // Value-only row updates leave existing detail levels intact; sequence changes may add or remove rows, or change a row's kind.
  if (change?.kind === "sequence") draft.reconcileDetailLevels(path, "all");
  draft.updateSync((sync) => DataSync.rowsFetched(sync, path));

  return draft.finish();
}

function recordRowsFetchFailed(state: DraftGridState, path: LevelPath, error: Error): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.rowsFetchFailed(sync, path, error));
  return draft.finish();
}

/**
 * The data source answered the commit that was out. The level of its writes may
 * have closed since: they are the user's, and end as they were answered. An
 * answer with a `problem` is a mistake in the host's code, and so a host error as well.
 */
function recordCommitAnswered(
  state: DraftGridState,
  { results, problem }: EffectResultOf["commit"],
): GridDraftTransition {
  const draft = createGridDraft(state);
  if (problem) draft.recordChange({ kind: "hostError", path: null, error: problem });
  draft.updateSync((sync) => DataSync.commitAnswered(sync, results));
  return draft.finish();
}

/**
 * The host reported that rows changed outside the grid: what is open where they
 * did is stale. A `changedUnderRowKeys` the grid cannot
 * read is a host error, and is read as "all" (`OutsideRowsChange.parse`).
 */
function recordRowsChangedOutside(state: DraftGridState, change: OutsideRowsChange): GridDraftTransition {
  const { path, changedUnderRowIds, problem } = OutsideRowsChange.parse(change);
  const draft = createGridDraft(state);
  if (problem) draft.recordChange({ kind: "hostError", path: null, error: problem });
  if (!OpenLevels.isOpen(state.openLevels, path)) return draft.finish();

  for (const each of [path, ...OpenLevels.under(state.openLevels, path, changedUnderRowIds)]) {
    draft.updateSync((sync) => DataSync.markStale(sync, each));
  }
  return draft.finish();
}

function recordOutsideChangesFailed(state: DraftGridState, error: Error): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.recordChange({ kind: "hostError", path: null, error });
  return draft.finish();
}

/** A data source may throw or reject with anything. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error("The rows could not be fetched", { cause: thrown });
}
