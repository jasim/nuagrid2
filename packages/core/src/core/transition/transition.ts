// The grid's one pure step: a state and an input in, the next state out, with
// the topics whose views may have changed and what to tell the host. An input
// is a command, or the result of an effect the state asked for. The shell runs
// it, delivers the topics to subscribers, and makes the outside work that is
// running match `state.effects`.
//
// Four stages, each taking what the one before made:
//   1. `parseEdit` (in `requests/`) says what the input does to the open edit,
//      or refuses the input, and the edit is ended so on a draft of the state.
//   2. `parseInput` (in `requests/`) checks the input against that draft into
//      checked inputs that hold references to what they act on, or refuses it.
//      It changes nothing, and with a refusal the draft is dropped: the edit is
//      still open.
//   3. `perform` does what each checked input asks, on the same draft. It
//      cannot refuse, and the modules agree again after each checked input.
//   4. `finalize` derives the next `effects`, the invalidation and the notices
//      from the changes that were recorded.

import { invalidatedBy, Invalidation } from "../../selectors";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { allEffects, recomputeEffectsOfChangedLevels, type EffectResult, type Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure } from "../open-levels";
import { noticesOf, type GridNotice } from "../notices";
import { parseEdit, parseInput, type CheckedInput, type GridCommand, type GridRefusal } from "../requests";
import { Expansion, PMap, type LevelPath, type PromiseId } from "../shared";
import { moveCursor, moveCursorInDirection, setAllDetailsExpanded, setDetailsExpanded } from "./commands";
import { recordEffectResult } from "./effect-results";
import { createGridDraft, type GridDraft, type GridDraftTransition } from "./grid-draft";
import type { GridState, SourceAbilities } from "./grid-state";

export type GridInput =
  | { readonly kind: "command"; readonly command: GridCommand }
  /** `ticket` names the effect that reports `result`. */
  | { readonly kind: "result"; readonly ticket: Ticket; readonly result: EffectResult };

/**
 * Result of dispatching a command. A refused command returns the original
 * `state` unchanged. `isConsumed` is present only for `"pressKey"` commands and is
 * true whenever the grid handled the key (even if the cursor did not move), so
 * the renderer can call `preventDefault()`.
 * `promiseId` is present only for `"refetchImmediate"` commands: the
 * `promiseEnded` notice that carries it says how the fetch ended.
 */
export type GridReply =
  | { readonly ok: true; readonly isConsumed?: boolean; readonly promiseId?: PromiseId }
  | { readonly ok: false; readonly refusal: GridRefusal };

export type GridTransition = {
  readonly state: GridState;
  readonly invalidation: Invalidation;
  readonly notices: readonly GridNotice[];
  readonly reply: GridReply;
};

const ACCEPTED: GridReply = { ok: true };

/** A grid that has fetched nothing yet. Its effects fetch the rows of its root level. */
export function createGridState(
  structure: GridStructure,
  areDetailsExpandedByDefault: boolean,
  { writableLevelNames }: SourceAbilities,
): GridState {
  const openLevels = OpenLevels.create(structure);
  const rootPath = OpenLevels.rootPath(openLevels);
  const draft = createGridDraft({
    life: "live",
    openLevels,
    detailsExpansion: Expansion.create(areDetailsExpandedByDefault),
    rowsByLevel: PMap.empty<LevelPath, ListedRows>().set(rootPath, ListedRows.create(rootPath)),
    sync: DataSync.create(),
    writableLevelNames,
    cursor: Cursor.create(),
    nextPromiseId: 1,
    nextEditId: 1,
  });
  draft.updateSync((sync) => DataSync.open(sync, rootPath));
  const { state } = draft.finish();
  return { ...state, effects: allEffects(state) };
}

export function transition(state: GridState, input: GridInput): GridTransition {
  const first = parseEdit(state, input);
  if (first.kind === "late") return noChange(state, ACCEPTED);
  if (first.kind === "refused") return refused(state, first.refusal);
  const draft = createGridDraft(state);
  draft.endEdit(first.end);
  const parsed = parseInput(draft.current(), first.input);
  if (parsed.kind === "refused") return refused(state, parsed.refusal);
  for (const each of parsed.inputs) perform(draft, each);
  const drafted = draft.finish();
  return finalize(state, drafted, input.kind, replyOf(parsed.isConsumed, drafted.promiseId));
}

function replyOf(isConsumed: boolean | undefined, promiseId: PromiseId | undefined): GridReply {
  if (isConsumed === undefined && promiseId === undefined) return ACCEPTED;
  return { ok: true, ...(isConsumed !== undefined && { isConsumed }), ...(promiseId !== undefined && { promiseId }) };
}

/** Does what one checked input asks on `draft`. Inputs are pre-validated by `parseInput`. */
function perform(draft: GridDraft, input: CheckedInput): void {
  switch (input.kind) {
    case "dispose":
      return draft.dispose();
    case "refetchWhenShown":
      return draft.updateSync((sync) => DataSync.markStale(sync, input.level.path));
    case "refetchImmediate":
      return draft.refetchImmediate(input.level.path);
    case "writeCells":
      return draft.updateSync((sync) => DataSync.write(sync, input.level.path, input.cells));
    case "retryWrite":
      return draft.updateSync((sync) => DataSync.retryWrite(sync, input.write.path, input.write.writeId));
    case "cancelWrite":
      return draft.updateSync((sync) => DataSync.cancelWrite(sync, input.write.path, input.write.writeId));
    case "setDetailsExpanded":
      return setDetailsExpanded(draft, input.row, input.isExpanded);
    case "setAllDetailsExpanded":
      return setAllDetailsExpanded(draft, input.level, input.areExpanded);
    case "moveCursor":
      return moveCursor(draft, input.to, input.placement);
    case "moveCursorInDirection":
      return moveCursorInDirection(draft, input);
    case "openEdit":
      return draft.openEdit(input.start, input.cell.value);
    case "reportEditValue":
      return draft.reportEditValue(input.report);
    case "result":
      return recordEffectResult(draft, input.effect, input.result);
  }
  // A kind with no case above is a type error here.
  input satisfies never;
}

/** Derive the next effects, topic invalidations, and host notices from the drafted changes. */
function finalize(
  before: GridState,
  { state, changes }: GridDraftTransition,
  cause: GridInput["kind"],
  reply: GridReply,
): GridTransition {
  if (state === before && changes.length === 0) return noChange(before, reply);
  return {
    state: { ...state, effects: recomputeEffectsOfChangedLevels(before.effects, before, state, changes) },
    invalidation: invalidatedBy(changes),
    notices: noticesOf(before, state, changes, cause),
    reply,
  };
}

/** Returns the state unchanged (used for no-op commands, unbound keys, and stale effect results). */
function noChange(state: GridState, reply: GridReply): GridTransition {
  return { state, invalidation: Invalidation.NONE, notices: [], reply };
}

/** The command could not apply; the state is returned untouched. */
function refused(state: GridState, refusal: GridRefusal): GridTransition {
  return { state, invalidation: Invalidation.NONE, notices: [], reply: { ok: false, refusal } };
}
