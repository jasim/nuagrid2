// Multi-step command handlers called by `perform` in `transition.ts` after
// `parseInput` validates the input (single-call commands invoke `GridDraft`
// directly inside `perform`). Each handler receives pre-validated references
// (such as `OpenLevel`, `ExpandableRow`, or `CursorDestination`) and updates
// the `GridDraft` without re-validating or refusing.

import type { CursorLocation, Placement } from "../cursor";
import { wrappedCursorMove } from "../movement";
import type { CheckedInput, CursorDestination, ExpandableRow, OpenLevel } from "../requests";
import { Expansion, RowId } from "../shared";
import type { GridDraft } from "./grid-draft";

// ============================================================================
// Updates
// ============================================================================

/**
 * Updates `detailsExpansion` for `rowId`, relocates the cursor if collapsing
 * hides it, and reconciles open detail levels and fetches under `rowId`.
 * Changes nothing if `rowId` already matches `isExpanded`.
 */
export function setDetailsExpanded(draft: GridDraft, { rowId }: ExpandableRow<"details">, isExpanded: boolean): void {
  const { detailsExpansion } = draft.current();
  if (Expansion.isExpanded(detailsExpansion, rowId) === isExpanded) return;
  draft.setDetailsExpansion(Expansion.setRowExpanded(detailsExpansion, rowId, isExpanded), RowId.levelPath(rowId), [
    rowId,
  ]);
}

/**
 * Updates `detailsExpansion` for all rows in `level` (or every level when
 * `level` is `null`), relocates the cursor if collapsing hides it, and
 * reconciles open detail levels and fetches. Changes nothing if expansion
 * state does not change.
 */
export function setAllDetailsExpanded(draft: GridDraft, level: OpenLevel | null, areExpanded: boolean): void {
  const state = draft.current();
  const path = level?.path ?? null;
  const detailsExpansion = Expansion.setAllRowsExpanded(state.detailsExpansion, path, areExpanded);
  if (detailsExpansion === state.detailsExpansion) return;
  draft.setDetailsExpansion(detailsExpansion, path, "all");
}

/**
 * Updates `rowExpansion` for `rowId`, lists or hides the rows under it, and
 * relocates the cursor if collapsing hides its row. Changes nothing if `rowId`
 * already matches `isExpanded`.
 */
export function setRowExpanded(draft: GridDraft, { rowId }: ExpandableRow<"rows">, isExpanded: boolean): void {
  const { rowExpansion } = draft.current();
  if (Expansion.isExpanded(rowExpansion, rowId) === isExpanded) return;
  draft.setRowExpansion(Expansion.setRowExpanded(rowExpansion, rowId, isExpanded), RowId.levelPath(rowId), [rowId]);
}

/**
 * Updates `rowExpansion` for all rows in `level` (or every level when `level`
 * is `null`), lists or hides child rows, and relocates the cursor if
 * collapsing hides its row, while leaving `detailsExpansion` unchanged. Does
 * nothing if expansion state does not change.
 */
export function setAllRowsExpanded(draft: GridDraft, level: OpenLevel | null, areExpanded: boolean): void {
  const state = draft.current();
  const path = level?.path ?? null;
  const rowExpansion = Expansion.setAllRowsExpanded(state.rowExpansion, path, areExpanded);
  if (rowExpansion === state.rowExpansion) return;
  draft.setRowExpansion(rowExpansion, path, "all");
}

/**
 * Moves the cursor to `to` (or to `"none"` when `to` is `null`) with the given
 * DOM `placement`. Both `moveCursor` and `press` commands call this function
 * with different `placement` values.
 */
export function moveCursor(draft: GridDraft, to: CursorDestination | null, placement: Placement): void {
  const location: CursorLocation =
    to === null
      ? { at: "none" }
      : to.colId === null
        ? { at: "row", rowId: to.rowId }
        : { at: "cell", rowId: to.rowId, colId: to.colId };
  draft.moveCursor(location, placement);
}

/**
 * Moves the cursor in `direction`, wrapping to the opposite edge of the grid
 * when the move crosses the first or last row. Where `wrappedCursorMove` leads to
 * the pager instead, the cursor stays and only the change that asks for its focus
 * is recorded. A move that leads nowhere, as End does on the last column, still
 * ends the range, as every plain move does.
 */
export function moveCursorInDirection(
  draft: GridDraft,
  { direction, pageRowCount, placement }: Extract<CheckedInput, { kind: "moveCursorInDirection" }>,
): void {
  const move = wrappedCursorMove(draft.current(), direction, pageRowCount);
  switch (move.kind) {
    case "stay":
      return draft.clearRange();
    case "to":
      return draft.moveCursor(move.location, placement);
    case "toPager":
      return draft.recordChange({ kind: "pagerReached", path: move.path, button: move.button });
  }
}
