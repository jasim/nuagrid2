// What an effect's result does to the draft, once checked.
//
// Effect results are never refused: `parseInput` drops a result whose effect
// the state no longer asks for, and failures are recorded in state or
// surfaced as notices. `recordEffectResult` narrows each result to its
// effect kind once at the boundary so every `record*` handler receives typed data.

import { DataSync } from "../data-sync";
import type { GridEffect, EffectResult, EffectResultOf } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { OutsideRowsChange, type LevelPath } from "../shared";
import { rowKeyCursorStaysOn, rowsExpandedIn, type GridDraft } from "./grid-draft";

/** Route an active effect's result to its handler. The shell pairs each effect with its own result type. */
export function recordEffectResult(draft: GridDraft, effect: GridEffect, result: EffectResult): void {
  if (effect.kind === "outsideChanges") {
    const report = result as EffectResultOf["outsideChanges"];
    return report.kind === "outsideChangesFailed"
      ? recordOutsideChangesFailed(draft, asError(report.error, "Changes to the rows could not be listened to"))
      : recordRowsChangedOutside(draft, report.change);
  }

  const { path } = effect;
  switch (effect.kind) {
    case "fetch": {
      const report = result as EffectResultOf["fetch"];
      return report.kind === "rowsFetchFailed"
        ? recordRowsFetchFailed(draft, path, asError(report.error, "The rows could not be fetched"))
        : recordRowsFetched(draft, path, report.nodes);
    }
    case "commit":
      return recordCommitAnswered(draft, result as EffectResultOf["commit"]);
  }
  // A kind with no case above is a type error here.
  effect satisfies never;
}

// -- Effect-result handlers --

/**
 * A level's fetch finished. Rows the grid cannot show fail the fetch just as a
 * data source error does. The saves confirmed while it was out are put on its
 * rows, which may have been read before them. The row that the cursor stays on is
 * listed also if the answer leaves it out, until the cursor leaves it
 * (`removeRowsListedForCursor`).
 */
function recordRowsFetched(draft: GridDraft, path: LevelPath, nodes: unknown): void {
  const state = draft.current();
  const savedMeanwhile = DataSync.fetchOut(state.sync, path)?.savedMeanwhile ?? [];
  const isExpanded = rowsExpandedIn(state, path);
  const parsed = ListedRows.replaceNodes(
    state.rowsByLevel.get(path)!,
    nodes,
    savedMeanwhile,
    isExpanded,
    rowKeyCursorStaysOn(state, path),
  );
  if (!parsed.ok) return recordRowsFetchFailed(draft, path, parsed.error);

  const { rows, change } = parsed;
  if (change !== null) draft.setRows(path, rows, change);
  draft.updateSync((sync) => DataSync.rowsFetched(sync, path));
}

function recordRowsFetchFailed(draft: GridDraft, path: LevelPath, error: Error): void {
  draft.updateSync((sync) => DataSync.rowsFetchFailed(sync, path, error));
}

/**
 * The data source answered the commit that was out. The level of its writes may
 * have closed since: they are the user's, and end as they were answered. An
 * answer with a `problem` is a mistake in the host's code, and so a host error as well.
 */
function recordCommitAnswered(draft: GridDraft, { results, problem }: EffectResultOf["commit"]): void {
  if (problem) draft.recordChange({ kind: "hostError", error: problem });
  draft.updateSync((sync) => DataSync.commitAnswered(sync, results));
}

/**
 * The host reported that rows changed outside the grid: what is open where they
 * did is stale. A `changedUnderRowKeys` the grid cannot
 * read is a host error, and is read as "all" (`OutsideRowsChange.parse`).
 */
function recordRowsChangedOutside(draft: GridDraft, change: OutsideRowsChange): void {
  const { path, changedUnderRowIds, problem } = OutsideRowsChange.parse(change);
  if (problem) draft.recordChange({ kind: "hostError", error: problem });
  const { openLevels } = draft.current();
  if (!OpenLevels.isOpen(openLevels, path)) return;

  for (const each of [path, ...OpenLevels.under(openLevels, path, changedUnderRowIds)]) {
    draft.updateSync((sync) => DataSync.markStale(sync, each));
  }
}

function recordOutsideChangesFailed(draft: GridDraft, error: Error): void {
  draft.recordChange({ kind: "hostError", error });
}

/** A data source may throw or reject with anything. `message` says what failed when that is not an `Error`. */
function asError(thrown: unknown, message: string): Error {
  return thrown instanceof Error ? thrown : new Error(message, { cause: thrown });
}
