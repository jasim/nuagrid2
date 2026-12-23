// The grid's one pure step: a state and an input in, the next state out, with
// the topics whose views may have changed and what to tell the host. An input
// is a command, or the result of an effect the state asked for. The shell runs
// it, delivers the topics to subscribers, and makes the outside work that is
// running match `state.effects`.
//
// Three stages, each taking what the one before made:
//   1. `parseInput` (in `requests/`) checks the input into a checked input
//      that holds references to what it acts on, or refuses it. It changes
//      nothing.
//   2. `perform` does what the checked input asks on a draft of the state. It
//      cannot refuse, and the modules agree again after each checked input.
//   3. `finalize` derives the next `effects`, the invalidation and the notices
//      from the changes that were recorded.

import { invalidatedBy, Invalidation } from "../../selectors";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { allEffects, recomputeEffectsOfChangedLevels, type EffectResult, type Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure } from "../open-levels";
import { noticesOf, type GridNotice } from "../notices";
import { parseInput, type CheckedInput, type GridCommand, type GridRefusal } from "../requests";
import { Expansion, PMap, type LevelPath, type PromiseId } from "../shared";
import {
  cancelWrite,
  dispose,
  moveCursor,
  moveCursorInDirection,
  refetchImmediate,
  refetchWhenShown,
  retryWrite,
  setAllDetailsExpanded,
  setDetailsExpanded,
  writeCells,
} from "./commands";
import { recordEffectResult } from "./effect-results";
import { createGridDraft, type GridDraftTransition } from "./grid-draft";
import type { DraftGridState, GridState, SourceAbilities } from "./grid-state";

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
  { writableLevelNames, shapes }: SourceAbilities,
): GridState {
  const openLevels = OpenLevels.create(structure);
  const rootPath = OpenLevels.rootPath(openLevels);
  const draft = createGridDraft({
    life: "live",
    openLevels,
    detailsExpansion: Expansion.create(areDetailsExpandedByDefault),
    rowsByLevel: PMap.empty<LevelPath, ListedRows>().set(rootPath, ListedRows.create(rootPath)),
    // No level is refreshed after a save: nothing asks a data source for a delay yet.
    sync: DataSync.create({ refreshDelayMilliseconds: null, shapes }),
    writableLevelNames,
    cursor: Cursor.create(),
    nextPromiseId: 1,
  });
  draft.updateSync((sync) => DataSync.open(sync, rootPath));
  const { state } = draft.finish();
  return { ...state, effects: allEffects(state) };
}

export function transition(state: GridState, input: GridInput): GridTransition {
  const parsed = parseInput(state, input);
  if (parsed.kind === "late") return noChange(state, ACCEPTED);
  if (parsed.kind === "refused") return refused(state, parsed.refusal);
  const performed = perform(state, parsed.inputs);
  return finalize(state, performed, replyOf(parsed.isConsumed, performed.promiseId));
}

function replyOf(isConsumed: boolean | undefined, promiseId: PromiseId | undefined): GridReply {
  if (isConsumed === undefined && promiseId === undefined) return ACCEPTED;
  return { ok: true, ...(isConsumed !== undefined && { isConsumed }), ...(promiseId !== undefined && { promiseId }) };
}

/** Executes each validated input in order on a state draft. Inputs are pre-validated by `parseInput`. */
function perform(state: DraftGridState, inputs: readonly CheckedInput[]): GridDraftTransition {
  let performed: GridDraftTransition = { state, changes: [] };
  for (const input of inputs) {
    const next = performOne(performed.state, input);
    performed = {
      state: next.state,
      changes: performed.changes.concat(next.changes),
      promiseId: next.promiseId ?? performed.promiseId,
    };
  }
  return performed;
}

function performOne(state: DraftGridState, input: CheckedInput): GridDraftTransition {
  switch (input.kind) {
    case "dispose":
      return dispose(state);
    case "refetchWhenShown":
      return refetchWhenShown(state, input.level);
    case "refetchImmediate":
      return refetchImmediate(state, input.level);
    case "writeCells":
      return writeCells(state, input.level, input.cells);
    case "retryWrite":
      return retryWrite(state, input.write);
    case "cancelWrite":
      return cancelWrite(state, input.write);
    case "setDetailsExpanded":
      return setDetailsExpanded(state, input.row, input.isExpanded);
    case "setAllDetailsExpanded":
      return setAllDetailsExpanded(state, input.level, input.areExpanded);
    case "moveCursor":
      return moveCursor(state, input.to, input.placement);
    case "moveCursorInDirection":
      return moveCursorInDirection(state, input);
    case "result":
      return recordEffectResult(state, input.effect, input.result);
  }
}

/** Derive the next effects, topic invalidations, and host notices from the drafted changes. */
function finalize(before: GridState, { state, changes }: GridDraftTransition, reply: GridReply): GridTransition {
  if (state === before && changes.length === 0) return noChange(before, reply);
  return {
    state: { ...state, effects: recomputeEffectsOfChangedLevels(before.effects, before, state, changes) },
    invalidation: invalidatedBy(changes),
    notices: noticesOf(before, state, changes),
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
