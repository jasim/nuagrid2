// What each command does to the draft, once checked. Its references hold what
// it needs, so none checks or refuses: `parseInput` did that.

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

/** End the grid. It drops all levels and rows so none of the host's data stays alive. */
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

/** Fetch a level's rows again: now, or after the fetch that is out for it, or once it is shown. */
export function refetchWhenShown(state: DraftGridState, { path }: OpenLevel): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.markStale(sync, path));
  return draft.finish();
}

/** Fetch a level's rows now, shown or hidden, and also when it was never opened. A new promise, which the result names, waits for the rows. */
export function refetchImmediate(state: DraftGridState, { path }: OpenableLevel): GridDraftTransition {
  const promiseId = state.nextPromiseId;
  const draft = createGridDraft({ ...state, nextPromiseId: promiseId + 1 });
  draft.refetchImmediate(path, promiseId);
  return { ...draft.finish(), promiseId };
}

/** Write cells of a level's rows. Each write has with it the row as last shown, for the data source. */
export function writeCells(
  state: DraftGridState,
  { path }: OpenLevel,
  cells: readonly WritableCell[],
): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.write(sync, path, cells));
  return draft.finish();
}

/** Save a failed write again. */
export function retryWrite(state: DraftGridState, { path, writeId }: RetryableWrite): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.retryWrite(sync, path, writeId));
  return draft.finish();
}

/** Take back a write that is not with the data source. */
export function cancelWrite(state: DraftGridState, { path, writeId }: CancellableWrite): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.updateSync((sync) => DataSync.cancelWrite(sync, path, writeId));
  return draft.finish();
}

/** Expand or collapse a row, with the levels and fetches under it. */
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

/** Expand or collapse every row of a level, or of every level with null, with the levels and fetches under them. */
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
 * Put the cursor where the command named, or nowhere with null: a press and
 * `moveCursor` both come here, told apart by their placement.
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

/** Open an edit on `cell`, where the cursor is. */
export function openEdit(state: DraftGridState, cell: EditableCell, start: CellEditorStart): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.openEdit(start, cell.value);
  return draft.finish();
}

/** Keep what the open editor holds. */
export function reportEditValue(state: DraftGridState, report: EditReport): GridDraftTransition {
  const draft = createGridDraft(state);
  draft.reportEditValue(report);
  return draft.finish();
}
