// Pure state machine entry point for a grid: `createGridState` builds the
// initial `GridState`, and `transition` advances a `GridState` by one
// `GridInput` (either a user/host command or the result of an active effect).
//
// `transition` performs no I/O. Instead, it returns the next `GridState`
// (including its updated `effects` map), the `invalidation` set for selector
// subscribers, the `notices` for the host and DOM, and a `reply` indicating
// whether the input was accepted or refused. The shell reconciles running
// effects against `state.effects` and delivers invalidations and notices.
//
// `transition` runs four stages in order:
// 1. `parseEdit` (`requests/`) decides whether the input keeps, cancels, or
//    commits an open cell edit (or refuses the input or ignores a late result),
//    and `draft.endEdit` applies that outcome to a speculative `GridDraft`.
// 2. `parseInput` (`requests/`) validates the input against that post-edit
//    draft and produces pre-validated `CheckedInput` steps (or refuses the
//    input, discarding the draft so the open edit remains intact).
// 3. `perform` applies each `CheckedInput` to the draft, preserving all
//    cross-slice invariants after every step. A `focusRow` that waits for rows
//    then goes on, when the step brought them (`continueFocusRow`).
// 4. `finalize` derives the next `effects`, `invalidation`, and `notices` from
//    the recorded `GridChange` list.
//
// Example usage:
//
//   const initial = createGridState(structure, false, { writableLevelNames: ["orders"] });
//   const { state, invalidation, notices, reply } = transition(initial, {
//     kind: "command",
//     command: { do: "refetch", path: rootPath },
//   });

import { invalidatedBy, Invalidation } from "../../selectors";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { allEffects, recomputeEffectsOfChangedLevels, type EffectResult, type Ticket } from "../effects";
import type { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure } from "../open-levels";
import { noticesOf, type GridNotice } from "../notices";
import {
  parseEdit,
  parseInput,
  type CheckedInput,
  type GridCommand,
  type GridRefusal,
  type ParseInputResult,
} from "../requests";
import {
  createInteraction,
  Expansion,
  PersistentMap,
  type Interaction,
  type LevelPath,
  type PageRequest,
  type Query,
  type RowId,
} from "../shared";
import {
  moveCursor,
  moveCursorInDirection,
  setAllDetailsExpanded,
  setAllRowsExpanded,
  setDetailsExpanded,
  setRowExpanded,
} from "./commands";
import { recordEffectResult } from "./effect-results";
import { continueFocusRow } from "./focus-row";
import { createGridDraft, type GridDraft, type GridDraftTransition, type ReplyIds } from "./grid-draft";
import type { GridState, SourceAbilities } from "./grid-state";

// ============================================================================
// Types
// ============================================================================

/** Input passed to `transition`: either a user/host command or the result of an active effect. */
export type GridInput =
  | { readonly kind: "command"; readonly command: GridCommand }
  /** `ticket` identifies the active effect in `state.effects` reporting `result`. */
  | { readonly kind: "result"; readonly ticket: Ticket; readonly result: EffectResult };

/**
 * Reply returned by `transition` for a dispatched input. A refused command
 * leaves `state` unchanged.
 * - `isConsumed`: present only for `"pressKey"` commands, and `true` whenever the
 *   grid handled the key (even if the cursor did not move) so the renderer can
 *   call `preventDefault()`.
 * - `settled`: present only for a `"setQuery"` or `"setPage"` that names the query
 *   or page the level has. Nothing was fetched, and there is no `promiseId`.
 * - `ReplyIds`: IDs allocated by commands such as `refetchImmediate`,
 *   `submitDraft`, `removeRows`, `focusRow`, and `addDraft`. When a tracked promise
 *   settles, a `promiseEnded` notice with that `PromiseId` reports its outcome.
 */
export type GridReply =
  | ({ readonly ok: true; readonly isConsumed?: boolean; readonly settled?: "unchanged" } & ReplyIds)
  | { readonly ok: false; readonly refusal: GridRefusal };

/** Complete output of `transition`: the next `state`, selector `invalidation`, host/DOM `notices`, and `reply`. */
export type GridTransition = {
  readonly state: GridState;
  readonly invalidation: Invalidation;
  readonly notices: readonly GridNotice[];
  readonly reply: GridReply;
};

// ============================================================================
// Constructors
// ============================================================================

/**
 * Creates an initial `"live"` `GridState` with the root level opened and its
 * initial fetch effect queued in `state.effects`. Each level opens with the
 * query and page that `initialQueries` and `initialPages` have for its level name,
 * and otherwise with an empty query and page 1. Its rows start expanded or
 * collapsed as the level's own options say, and otherwise as the two arguments say. With `mountedRows: "reported"` no
 * row counts as mounted until `setMountedRows` names it. The last argument says what
 * the user's presses and keys work on.
 */
export function createGridState(
  structure: GridStructure,
  areDetailsExpandedByDefault: boolean,
  { writableLevelNames }: SourceAbilities,
  areRowsExpandedByDefault = true,
  initialQueries: Readonly<Record<string, Query>> = {},
  initialPages: Readonly<Record<string, PageRequest>> = {},
  mountedRows: "all" | "reported" = "all",
  interaction: Interaction = createInteraction(),
): GridState {
  const draft = createGridDraft({
    life: "live",
    ...interaction,
    openLevels: OpenLevels.create(structure, initialQueries, initialPages, mountedRows),
    detailsExpansion: Expansion.create(
      areDetailsExpandedByDefault,
      defaultsByLevelName(structure, "areDetailsExpandedByDefault"),
    ),
    rowExpansion: Expansion.create(
      areRowsExpandedByDefault,
      defaultsByLevelName(structure, "areRowsExpandedByDefault"),
    ),
    rowsByLevel: PersistentMap.empty<LevelPath, ListedRows>(),
    sync: DataSync.create(),
    writableLevelNames,
    cursor: Cursor.create(),
    selectedRowIds: PersistentMap.empty<RowId, true>(),
    rowSelectionStart: null,
    nextPromiseId: 1,
    nextEditId: 1,
    nextDraftNumber: 1,
  });
  draft.openRoot();
  const { state } = draft.finish();
  return { ...state, effects: allEffects(state) };
}

// ============================================================================
// Updates
// ============================================================================

/** Advances `state` by one `input`, returning the next `GridState`, `invalidation`, `notices`, and `reply`. */
export function transition(state: GridState, input: GridInput): GridTransition {
  const first = parseEdit(state, input);
  if (first.kind === "late") return noChange(state, ACCEPTED);
  if (first.kind === "refused") return refused(state, first.refusal);
  const draft = createGridDraft(state);
  draft.endEdit(first.end);
  const parsed = parseInput(draft.current(), first.input);
  if (!parsed.ok) return refused(state, parsed.refusal);
  for (const each of parsed.inputs) perform(draft, each);
  continueFocusRow(draft);
  const drafted = draft.finish();
  return finalize(state, drafted, input.kind, replyOf(parsed, drafted.replyIds));
}

// ============================================================================
// Internal
// ============================================================================

const ACCEPTED: GridReply = { ok: true };

/** How the rows of each level start, for the levels whose own options say it. */
function defaultsByLevelName(
  { levels }: GridStructure,
  option: "areDetailsExpandedByDefault" | "areRowsExpandedByDefault",
): ReadonlyMap<string, boolean> {
  return new Map(
    Object.entries(levels).flatMap(([levelName, { options }]) => {
      const isExpandedByDefault = options?.[option];
      return isExpandedByDefault === undefined ? [] : [[levelName, isExpandedByDefault] as const];
    }),
  );
}

function replyOf(
  { isConsumed, settled }: Extract<ParseInputResult, { readonly ok: true }>,
  replyIds: ReplyIds,
): GridReply {
  return { ok: true, ...(isConsumed !== undefined && { isConsumed }), ...(settled && { settled }), ...replyIds };
}

/** Applies one pre-validated `CheckedInput` to `draft`. */
function perform(draft: GridDraft, input: CheckedInput): void {
  switch (input.kind) {
    case "dispose":
      return draft.dispose();
    case "refetchWhenShown":
      return draft.updateSync((sync) => DataSync.markStale(sync, input.level.path));
    case "refetchImmediate":
      return draft.refetchImmediate(input.level.path);
    case "setQuery":
      return draft.setQuery(input.level.path, input.query);
    case "setPage":
      return draft.setPage(input.level.path, input.page);
    case "setMountedRows":
      return draft.setMountedRows(input.level.path, input.rows);
    case "writeCells":
      return draft.writeCells(input.level.path, input.cells);
    case "addDraft":
      return draft.addDraft(input.level.path, input.values);
    case "submitDraft":
      return draft.submitDraft(input.draft.path, input.draft.rowKey);
    case "removeRows":
      return draft.removeRows(input.level.path, input.rows);
    case "retryWrite":
      return draft.updateSync((sync) => DataSync.retryWrite(sync, input.write.path, input.write.writeId));
    case "cancelWrite":
      return draft.updateSync((sync) => DataSync.cancelWrite(sync, input.write.path, input.write.writeId));
    case "setDetailsExpanded":
      return setDetailsExpanded(draft, input.row, input.isExpanded);
    case "setAllDetailsExpanded":
      return setAllDetailsExpanded(draft, input.level, input.areExpanded);
    case "setRowExpanded":
      return setRowExpanded(draft, input.row, input.isExpanded);
    case "setAllRowsExpanded":
      return setAllRowsExpanded(draft, input.level, input.areExpanded);
    case "moveCursor":
      return moveCursor(draft, input.to, input.placement);
    case "focusRow":
      return draft.startFocusRow(input.rowId, input.colId, input.placement);
    case "cancelFocusRow":
      return draft.endFocusRow("cancelled");
    case "moveCursorInDirection":
      return moveCursorInDirection(draft, input);
    case "extendRange":
      return draft.extendRange(input.to, input.placement);
    case "clearRange":
      return draft.clearRange();
    case "setRowsSelected":
      return draft.setRowsSelected(input.rowIds, input.areSelected);
    case "selectOnlyRows":
      return draft.selectOnlyRows(input.rowIds);
    case "setRowSelectionStart":
      return draft.setRowSelectionStart(input.rowId);
    case "openEdit":
      return draft.openEdit(input.start, input.cell.value);
    case "activateCell":
      return draft.recordChange({ kind: "cellActivated", activation: input.activation, context: input.context });
    case "activateRow":
      return draft.recordChange({ kind: "rowActivated", row: input.row, path: input.path });
    case "reportEditValue":
      return draft.reportEditValue(input.report);
    case "result":
      return recordEffectResult(draft, input.effect, input.result);
  }
  input satisfies never;
}

/** Derives the next `effects`, topic `invalidation`, and host `notices` from the drafted changes. */
function finalize(
  before: GridState,
  { state, changes }: GridDraftTransition,
  cause: GridInput["kind"],
  reply: GridReply,
): GridTransition {
  if (state === before && changes.length === 0) return noChange(before, reply);
  return {
    // A change that only makes a notice leaves the state the same object.
    state:
      state === before
        ? before
        : { ...state, effects: recomputeEffectsOfChangedLevels(before.effects, before, state, changes) },
    invalidation: invalidatedBy(changes),
    notices: noticesOf(before, state, changes, cause),
    reply,
  };
}

/** Returns `state` unchanged with no invalidations or notices (used for no-ops, unbound keys, and stale effect results). */
function noChange(state: GridState, reply: GridReply): GridTransition {
  return { state, invalidation: Invalidation.NONE, notices: [], reply };
}

/** Returns `state` unchanged with a refused `GridReply`. */
function refused(state: GridState, refusal: GridRefusal): GridTransition {
  return { state, invalidation: Invalidation.NONE, notices: [], reply: { ok: false, refusal } };
}
