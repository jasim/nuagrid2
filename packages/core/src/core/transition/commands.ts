// Command execution functions called by `perform` after `parseInput` validates
// the input. Each function receives pre-validated references (such as
// `OpenLevel` or `WritableCell`) and updates `DraftGridState` without
// re-validating or refusing.

import { Cursor, type CursorLocation, type EditReport, type Placement } from "../cursor";
import { DataSync } from "../data-sync";
import { wrappedCursorMove } from "../movement";
import { OpenLevels } from "../open-levels";
import type {
  CancellableWrite,
  CheckedInput,
  CursorDestination,
  EditableCell,
  ExpandableRow,
  OpenableLevel,
  OpenLevel,
  RetryableWrite,
  WritableCell,
} from "../requests";
import { Expansion, PMap, RowId, type CellEditorStart } from "../shared";
import { createGridDraft, type GridDraftTransition } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

/**
 * Disposes the grid, setting `life` to `"disposed"` and clearing open levels,
 * loaded rows, expansion state, cursor, and sync state so no host row data
 * remains referenced.
 */
export function dispose(state: DraftGridState): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.dispose(sync));
  const closed = draft.finish();
  return {
    state: {
      ...closed.state,
      life: "disposed",
      openLevels: OpenLevels.closeAll(state.openLevels),
      detailsExpansion: Expansion.create(false),
      rowsByLevel: PMap.empty(),
      cursor: Cursor.create(),
    },
    changes: [...closed.changes, { kind: "disposed", path: null }],
  };
}

/**
 * Marks `path` stale in `sync`, which starts a fetch immediately if `path` is
 * shown and no fetch is in flight, after the current fetch finishes, or once
 * `path` becomes shown.
 */
export function refetchWhenShown(state: DraftGridState, { path }: OpenLevel): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.markStale(sync, path));
  return draft.finish();
}

/**
 * Allocates a new `PromiseId` and starts an immediate fetch for `path` (opening
 * `path` first if needed, even while hidden), returning that `promiseId` on the
 * draft transition for the command reply.
 */
export function refetchImmediate(state: DraftGridState, { path }: OpenableLevel): GridDraftTransition {
  const promiseId = state.nextPromiseId;
  const draft = createGridDraft({ ...state, nextPromiseId: promiseId + 1 });
  draft.refetchImmediate(path, promiseId);
  return { ...draft.finish(), promiseId };
}

/**
 * Records pending cell writes for `path` in `sync` and overlays them onto
 * `rowsByLevel`. Each `WritableCell` already includes the row's current values
 * for the data source commit.
 */
export function writeCells(
  state: DraftGridState,
  { path }: OpenLevel,
  cells: readonly WritableCell[],
): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.write(sync, path, cells));
  return draft.finish();
}

/** Re-queues a failed pending write (`writeId`) in `sync` so the shell commits it again. */
export function retryWrite(state: DraftGridState, { path, writeId }: RetryableWrite): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.retryWrite(sync, path, writeId));
  return draft.finish();
}

/** Removes a failed or unsent pending write (`writeId`) from `sync` and restores the saved cell value in `rowsByLevel`. */
export function cancelWrite(state: DraftGridState, { path, writeId }: CancellableWrite): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.cancelWrite(sync, path, writeId));
  return draft.finish();
}

/**
 * Updates `detailsExpansion` for `rowId`, relocates the cursor if collapsing
 * hides it, and reconciles open detail levels and fetches under `rowId`.
 * Returns `state` unchanged if `rowId` already matches `isExpanded`.
 */
export function setDetailsExpanded(
  state: DraftGridState,
  { rowId }: ExpandableRow,
  isExpanded: boolean,
): GridDraftTransition {
  if (Expansion.isExpanded(state.detailsExpansion, rowId) === isExpanded) return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.setDetailsExpansion(Expansion.withExpanded(state.detailsExpansion, rowId, isExpanded), RowId.levelPath(rowId), [
    rowId,
  ]);
  return draft.finish();
}

/**
 * Updates `detailsExpansion` for all rows in `level` (or every level when
 * `level` is `null`), relocates the cursor if collapsing hides it, and
 * reconciles open detail levels and fetches. Returns `state` unchanged if
 * expansion state does not change.
 */
export function setAllDetailsExpanded(
  state: DraftGridState,
  level: OpenLevel | null,
  areExpanded: boolean,
): GridDraftTransition {
  const path = level?.path ?? null;
  const detailsExpansion = Expansion.withAllExpanded(state.detailsExpansion, path, areExpanded);
  if (detailsExpansion === state.detailsExpansion) return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.setDetailsExpansion(detailsExpansion, path, "all");
  return draft.finish();
}

/**
 * Moves the cursor to `to` (or to `"none"` when `to` is `null`) with the given
 * DOM `placement`. Both `moveCursor` and `press` commands call this function
 * with different `placement` values.
 */
export function moveCursor(
  state: DraftGridState,
  to: CursorDestination | null,
  placement: Placement,
): GridDraftTransition {
  const location: CursorLocation =
    to === null
      ? { at: "none" }
      : to.colId === null
        ? { at: "row", rowId: to.rowId }
        : { at: "cell", rowId: to.rowId, colId: to.colId };
  const draft = createGridDraft(state);
  draft.moveCursor(location, placement);
  return draft.finish();
}

/**
 * Moves the cursor in `direction`, wrapping to the opposite edge of the grid
 * when the move crosses the first or last row. Returns `state` unchanged if
 * the cursor does not move.
 */
export function moveCursorInDirection(
  state: DraftGridState,
  { direction, pageRowCount, placement }: Extract<CheckedInput, { kind: "moveCursorInDirection" }>,
): GridDraftTransition {
  const move = wrappedCursorMove(state, direction, pageRowCount);
  if (move.kind === "stay") return { state, changes: [] };
  const draft = createGridDraft(state);
  draft.moveCursor(move.location, placement);
  return draft.finish();
}

/** Opens a cell editor on the cursor's current cell (`cell`) with `start` and `cell.value` as its initial value. */
export function openEdit(state: DraftGridState, cell: EditableCell, start: CellEditorStart): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.openEdit(start, cell.value);
  return draft.finish();
}

/** Stores the open editor's latest `report` on `cursor` so later commits can write it. */
export function reportEditValue(state: DraftGridState, report: EditReport): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.reportEditValue(report);
  return draft.finish();
}
