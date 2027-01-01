// Applies validated effect results from the shell to a `GridDraft`.
//
// Effect results are never refused, because `parseInput` drops any result whose
// effect ticket is no longer in `state.effects` and failures are recorded in
// `DataSync` or emitted as `hostError` notices. `recordEffectResult` narrows
// each result once by `effect.kind` so each handler receives typed data.

import { DataSync } from "../data-sync";
import type { GridEffect, EffectResult, EffectResultOf } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, OutsideRowsChange, type LevelPath } from "../shared";
import { rowKeyCursorStaysOn, expandedRowsIn, type GridDraft } from "./grid-draft";

// ============================================================================
// Updates
// ============================================================================

/** Routes an active effect's `result` to its handler. The shell guarantees each effect is paired with its matching result type. */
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
        : recordRowsFetched(draft, effect, report);
    }
    case "commit":
      return recordCommitAnswered(draft, result as EffectResultOf["commit"]);
  }
  effect satisfies never;
}

// ============================================================================
// Internal
// ============================================================================

/**
 * Applies the `answer` to the fetch `asked`, putting `userEditsSavedDuringFetch` in
 * the fetched rows and retaining `rowKeyCursorStaysOn` if omitted by the
 * answer. An invalid row or page fails the fetch in `DataSync` just like a
 * data-source error.
 */
function recordRowsFetched(
  draft: GridDraft,
  asked: Extract<GridEffect, { kind: "fetch" }>,
  answer: { readonly nodes: unknown; readonly page?: unknown },
): void {
  const { path } = asked;
  const state = draft.current();
  const userEditsSavedDuringFetch = DataSync.fetchOut(state.sync, path)?.userEditsSavedDuringFetch ?? [];
  const expandedRows = expandedRowsIn(state, path);
  const rowsBefore = state.rowsByLevel.get(path)!;
  const parsed = ListedRows.replaceNodes(
    rowsBefore,
    asked,
    answer,
    userEditsSavedDuringFetch,
    expandedRows,
    rowKeyCursorStaysOn(state, path),
  );
  if (!parsed.ok) return recordRowsFetchFailed(draft, path, parsed.error);

  const { rows, change } = parsed;
  if (change !== null) draft.setRows(path, rows, change);
  if (change?.kind === "sequence") expandRowsNewlyContextOnly(draft, path, rowsBefore, rows);
  draft.updateSync((sync) => DataSync.rowsFetched(sync, path));
}

/**
 * Expands those of `rows`, just stored for `path`, that the answer returned only because a deeper row
 * matched, so that the match is listed. A row that was there for that reason in
 * `rowsBefore` stays as it is, because the user may have collapsed it since.
 */
function expandRowsNewlyContextOnly(draft: GridDraft, path: LevelPath, rowsBefore: ListedRows, rows: ListedRows): void {
  const { rowExpansion } = draft.current();
  if (Expansion.isEveryRowExpanded(rowExpansion, path)) return;
  const collapsed = ListedRows.rowIdsNewlyContextOnly(rowsBefore, rows).filter(
    (rowId) => !Expansion.isExpanded(rowExpansion, rowId),
  );
  if (collapsed.length > 0) draft.setRowExpansion(Expansion.expandRows(rowExpansion, collapsed), path, collapsed);
}

function recordRowsFetchFailed(draft: GridDraft, path: LevelPath, error: Error): void {
  draft.updateSync((sync) => DataSync.rowsFetchFailed(sync, path, error));
}

/**
 * Settles the in-flight commit in `DataSync` (even if the target level has
 * since closed). If the shell flagged a host contract violation in `error`,
 * records a `hostError` notice as well.
 */
function recordCommitAnswered(draft: GridDraft, { results, error }: EffectResultOf["commit"]): void {
  if (error) draft.recordChange({ kind: "hostError", error });
  draft.updateSync((sync) => DataSync.commitAnswered(sync, results));
}

/**
 * Marks `change.path` and any affected open descendant levels stale after an
 * external change report. If `changedUnderRowKeys` is malformed, records a
 * `hostError` and treats it as `"all"` via `OutsideRowsChange.parse`.
 */
function recordRowsChangedOutside(draft: GridDraft, change: OutsideRowsChange): void {
  const { path, changedUnderRowIds, error } = OutsideRowsChange.parse(change);
  if (error) draft.recordChange({ kind: "hostError", error });
  const { openLevels } = draft.current();
  if (!OpenLevels.isOpen(openLevels, path)) return;

  for (const each of [path, ...OpenLevels.under(openLevels, path, changedUnderRowIds)]) {
    draft.updateSync((sync) => DataSync.markStale(sync, each));
  }
}

function recordOutsideChangesFailed(draft: GridDraft, error: Error): void {
  draft.recordChange({ kind: "hostError", error });
}

/** Wraps a non-`Error` thrown value in an `Error` with `message` and `cause`. */
function asError(thrown: unknown, message: string): Error {
  return thrown instanceof Error ? thrown : new Error(message, { cause: thrown });
}
