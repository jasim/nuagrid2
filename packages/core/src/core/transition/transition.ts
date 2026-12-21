// The grid's one pure step: a state and an input in, the next state out, with
// the topics whose views may have changed and what to tell the host. An input
// is a command, or the result of an effect the state asked for. The shell runs
// it, delivers the topics to subscribers, and makes the outside work that is
// running match `state.effects`.
//
// Four stages, each taking what the one before made:
//   1. `parseInput` (in `requests/`) checks the input into a checked input
//      that holds references to what it acts on, or refuses it. It changes
//      nothing.
//   2. `perform` does what the checked input asks on a draft of the state. It
//      cannot refuse.
//   3. `settle` puts right what that left inconsistent, and marks the draft
//      settled: it follows rows that were expanded or collapsed into the
//      levels they show and hide.
//   4. `finalize` derives the next `effects`, the invalidation and the notices
//      from the changes that were recorded.

import { invalidatedBy, Invalidation } from "../../selectors";
import { Cursor } from "../cursor";
import { DataSync } from "../data-sync";
import { allEffects, recomputeEffectsOfChangedLevels, type EffectResult, type Ticket } from "../effects";
import { ListedRows } from "../listed-rows";
import { OpenLevels, type GridStructure } from "../open-levels";
import { noticesOf, type GridNotice } from "../notices";
import { parseInput, type CheckedInput, type GridCommand, type GridRefusal } from "../requests";
import { Expansion, PMap, type LevelPath } from "../shared";
import { dispose, moveCursor, refetch, setAllDetailsExpanded, setDetailsExpanded } from "./commands";
import { dispatchEffectResult } from "./effect-results";
import { followExpansion } from "./shown-levels";
import type { GridDraftResult } from "./grid-draft";
import type { DraftGridState, GridState } from "./grid-state";

export type GridInput =
  | { readonly kind: "command"; readonly command: GridCommand }
  /** `ticket` names the effect that reports `result`. */
  | { readonly kind: "result"; readonly ticket: Ticket; readonly result: EffectResult };

/** A refused command changed nothing: the state is the same object as before. */
export type GridReply = { readonly ok: true } | { readonly ok: false; readonly refusal: GridRefusal };

export type GridTransition = {
  readonly state: GridState;
  readonly invalidation: Invalidation;
  readonly notices: readonly GridNotice[];
  readonly reply: GridReply;
};

const ACCEPTED: GridReply = { ok: true };

/** A grid that has fetched nothing yet. Its effects fetch the rows of its root level. */
export function createGridState(structure: GridStructure, detailsExpandedByDefault: boolean): GridState {
  const openLevels = OpenLevels.create(structure);
  const rootPath = OpenLevels.rootPath(openLevels);
  const state: DraftGridState = {
    life: "live",
    openLevels,
    detailsExpansion: Expansion.create(detailsExpandedByDefault),
    rowsByLevel: PMap.empty<LevelPath, ListedRows>().set(rootPath, ListedRows.create(rootPath)),
    sync: DataSync.open(DataSync.NO_SYNC, rootPath)[0],
    cursor: Cursor.create(),
    hasUnsavedWork: false,
  };
  return { ...state, effects: allEffects(state) };
}

export function transition(state: GridState, input: GridInput): GridTransition {
  const parsed = parseInput(state, input);
  if (parsed.kind === "late") return noChange(state);
  if (parsed.kind === "refused") return refused(state, parsed.refusal);
  return finalize(state, settle(state, perform(state, parsed.inputs)));
}

/** Does what each checked input asks, in order, on a draft of the state. None checks: its references hold what it needs. */
function perform(state: DraftGridState, inputs: readonly CheckedInput[]): GridDraftResult {
  let performed: GridDraftResult = { state, changes: [] };
  for (const input of inputs) {
    const next = performOne(performed.state, input);
    performed = { state: next.state, changes: performed.changes.concat(next.changes) };
  }
  return performed;
}

function performOne(state: DraftGridState, input: CheckedInput): GridDraftResult {
  switch (input.do) {
    case "dispose":
      return dispose(state);
    case "refetch":
      return refetch(state, input.level);
    case "setDetailsExpanded":
      return setDetailsExpanded(state, input.row, input.expanded);
    case "setAllDetailsExpanded":
      return setAllDetailsExpanded(state, input.level, input.expanded);
    case "moveCursor":
      return moveCursor(state, input.to, input.placement);
    case "result":
      return dispatchEffectResult(state, input.effect, input.result);
  }
}

/** A draft whose modules agree. Only `settle` makes one, and only `finalize` takes one. */
type Settled = GridDraftResult & { readonly [settledMark]: true };

const settledMark: unique symbol = Symbol("settled");

/** Put right what performing on `before` left inconsistent: what rows that were expanded or collapsed show and hide. */
function settle(before: DraftGridState, performed: GridDraftResult): Settled {
  return { ...followExpansion(before, performed), [settledMark]: true };
}

/** Derive the next effects, topic invalidations, and host notices from the drafted changes. */
function finalize(before: GridState, { state, changes }: Settled): GridTransition {
  if (state === before && changes.length === 0) return noChange(before);
  return {
    state: { ...state, effects: recomputeEffectsOfChangedLevels(before.effects, before, state, changes) },
    invalidation: invalidatedBy(changes, state),
    notices: noticesOf(changes),
    reply: ACCEPTED,
  };
}

/** The input asked for what is already so, or an effect result came too late to matter. */
function noChange(state: GridState): GridTransition {
  return { state, invalidation: Invalidation.none, notices: [], reply: ACCEPTED };
}

/** The command could not apply; the state is returned untouched. */
function refused(state: GridState, refusal: GridRefusal): GridTransition {
  return { state, invalidation: Invalidation.none, notices: [], reply: { ok: false, refusal } };
}
