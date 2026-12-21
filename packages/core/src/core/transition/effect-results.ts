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
import { RowId, type LevelPath, type OutsideRowsChange, type RowKey } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";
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
  draft.updateSync(path, (sync) => DataSync.rowsFetched(sync, path));

  const { rows, change } = parsed;
  if (change !== null) draft.setRows(path, rows, change);
  // Other values alone leave each row with the levels it has.
  if (change?.kind === "sequence") draft.followRows(path, "all");

  return draft.finish();
}

function recordRowsFetchFailed(state: DraftGridState, path: LevelPath, error: Error): GridDraftResult {
  const draft = createGridDraft(state);
  draft.updateSync(path, (sync) => DataSync.rowsFetchFailed(sync, path, error));
  return draft.finish();
}

/** The host reported that rows changed outside the grid: fetches again what is open where they did, or once it is shown. */
function recordRowsChangedOutside(state: DraftGridState, { path, changedUnder = [] }: OutsideRowsChange): GridDraftResult {
  if (!OpenLevels.isOpen(state.openLevels, path)) return { state, changes: [] };

  const draft = createGridDraft(state);
  for (const each of [path, ...OpenLevels.under(state.openLevels, path, entityIdsOf(path, changedUnder))]) {
    draft.fetchWhenShown(each, (sync) => DataSync.rowsChangedOutside(sync, each));
  }
  return draft.finish();
}

/**
 * The ids of the rows of the level at `path` that the host names by key: the
 * one place its keys become ids. Only an entity has levels under it, whichever
 * kind of entity it is. The host may name rows the grid has yet to refuse, so
 * a key that is not a string, or is empty, names none.
 */
function entityIdsOf(path: LevelPath, rowKeys: readonly RowKey[] | "all"): readonly RowId[] | "all" {
  if (rowKeys === "all") return "all";
  return rowKeys.flatMap((key) => (typeof key === "string" && key !== "" ? [RowId.createForEntity(path, key)] : []));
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
