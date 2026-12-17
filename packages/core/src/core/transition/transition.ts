// The grid's one pure step: a state and an input in, the next state out, with
// the topics whose views may have changed and what to tell the host. An input
// is a command, or the result of an effect the state asked for. The shell runs
// it, delivers the topics to subscribers, and makes the outside work that is
// running match `state.effects`.
//
// Pipeline:
//   1. Route the input to `dispatchCommand` or `dispatchEffectResult`.
//   2. That handler resolves preconditions and drafts the state changes.
//   3. `finalize` derives updated `effects`, `invalidation`, and `notices` from the
//      recorded changes.

import { invalidatedBy, type Invalidation } from "../../selectors";
import { NO_SYNC } from "../data-sync";
import {
  allEffects,
  recomputeEffectsOfChangedLevels,
  type EffectResult,
  type Ticket,
} from "../effects";
import { createLevelRows, type LevelRows } from "../level-rows";
import { createOpenLevels, rootLevelIdOf, type GridStructure } from "../levels";
import { noticesOf, type GridNotice } from "../notices";
import { PMap, rootPath, type DetailsDefaultExpanded, type LevelId, type RowKey } from "../shared";
import { dispatchCommand, type GridCommand, type GridRefusal } from "./commands";
import { dispatchEffectResult } from "./effect-results";
import type { GridDraftResult } from "./grid-draft";
import type { DraftGridState, GridState } from "./grid-state";

export type { GridCommand, GridRefusal } from "./commands";

export type GridInput = (
  | { readonly kind: "command"; readonly command: GridCommand }
  /** `ticket` names the effect that reports `result`. */
  | { readonly kind: "result"; readonly ticket: Ticket; readonly result: EffectResult }
) & {
  // What `transition` cannot get for itself and stay pure. Nothing reads
  // either yet: the refresh after a save will need the time of a result, and a
  // blank row will need a key.
  /** Milliseconds from when the grid was made to now. */
  readonly elapsedMs: number;
  /** Row keys nobody has used. */
  readonly rowKeys: readonly RowKey[];
};

/** A refused command changed nothing: the state is the same object as before. */
export type GridReply = { readonly ok: true } | { readonly ok: false; readonly refusal: GridRefusal };

export type GridTransition = {
  readonly state: GridState;
  readonly invalidation: Invalidation;
  readonly notices: readonly GridNotice[];
  readonly reply: GridReply;
};

const ACCEPTED: GridReply = { ok: true };

/** A grid that has fetched nothing yet. Its effects ask the data source for its root level. */
export function createGridState(structure: GridStructure, defaultDetailsExpanded: DetailsDefaultExpanded): GridState {
  const openLevels = createOpenLevels(structure, defaultDetailsExpanded);
  const state: DraftGridState = {
    life: "live",
    openLevels,
    rowsByLevel: PMap.empty<LevelId, LevelRows>().set(
      rootLevelIdOf(openLevels),
      createLevelRows(rootPath(structure.rootLevel)),
    ),
    sync: NO_SYNC,
    cursor: { at: "none" },
    hasUnsavedWork: false,
  };
  return { ...state, effects: allEffects(state) };
}

export function transition(state: GridState, input: GridInput): GridTransition {
  if (input.kind === "result") {
    // An effect the state no longer asks for has nothing to say: its level has
    // closed, another fetch took its place, or the grid has ended.
    const effect = state.effects.get(input.ticket);
    return effect ? finalize(state, dispatchEffectResult(state, effect, input.result)) : noChange(state);
  }

  const outcome = dispatchCommand(state, input.command);
  return "why" in outcome ? refused(state, outcome) : finalize(state, outcome);
}

/** Derive the next effects, topic invalidations, and host notices from the drafted changes. */
function finalize(before: GridState, { state, changes }: GridDraftResult): GridTransition {
  if (state === before && changes.length === 0) return noChange(before);
  return {
    state: { ...state, effects: recomputeEffectsOfChangedLevels(before.effects, before, state, changes) },
    invalidation: invalidatedBy(changes),
    notices: noticesOf(changes),
    reply: ACCEPTED,
  };
}

/** The input asked for what is already so, or an effect result came too late to matter. */
function noChange(state: GridState): GridTransition {
  return { state, invalidation: [], notices: [], reply: ACCEPTED };
}

/** The command could not apply; the state is returned untouched. */
function refused(state: GridState, refusal: GridRefusal): GridTransition {
  return { state, invalidation: [], notices: [], reply: { ok: false, refusal } };
}
