// The grid's one pure step: a state and an input in, the next state out, with
// the topics whose views may have changed and what to tell the host. An input
// is a command, or the result of an effect the state asked for. The shell runs
// it, delivers the topics to subscribers, and makes the outside work that is
// running match `state.effects`.
//
// An input is checked here, applied by `apply.ts`, and finished here: `finish`
// is the only place that finds what follows from the changes it made.

import { Invalidation, invalidatedBy } from "../../selectors";
import { NO_SYNC } from "../data-sync";
import {
  allEffects,
  NO_EFFECTS,
  recomputeEffectsOfChangedLevels,
  type GridEffect,
  type GridResult,
  type ResultOf,
  type Ticket,
} from "../effects";
import { displayedRow, NO_ROWS } from "../level-rows";
import { canExpandDetails, createLevels, levelAt, levelInfo, rootLevelOf, type GridStructure } from "../levels";
import { noticesOf, type GridNotice } from "../notices";
import { PMap, type DefaultExpanded, type LevelId, type RowId, type RowKey } from "../shared";
import {
  attached,
  changedOutside,
  disposed,
  fetched,
  notAttached,
  notFetched,
  refetched,
  rowExpanded,
  type Applied,
} from "./apply";
import type { GridState, StateWithoutEffects } from "./grid-state";

export type GridCommand =
  /** Show or hide the detail levels under a row. Their rows are fetched when they are shown, each time. */
  | { readonly do: "setDetailsExpanded"; readonly level: LevelId; readonly row: RowId; readonly expanded: boolean }
  /** Fetch a level's rows again, as after a fetch that failed. The rows it has stay until the new ones come. */
  | { readonly do: "refetch"; readonly level: LevelId }
  /** End the grid. It lets go of its rows, and refuses every later command. */
  | { readonly do: "dispose" };

export type GridInput = (
  | { readonly kind: "command"; readonly command: GridCommand }
  /** `ticket` names the effect that reports `result`. */
  | { readonly kind: "result"; readonly ticket: Ticket; readonly result: GridResult }
) & {
  // What `transition` cannot get for itself and stay pure. Nothing reads
  // either yet: the refresh after a save will need the time of a result, and a
  // blank row will need a key.
  /** Milliseconds from when the grid was made to now. */
  readonly elapsedMs: number;
  /** Row keys nobody has used. */
  readonly rowKeys: readonly RowKey[];
};

/** Why a command did not apply. */
export type GridRefusal =
  | { readonly why: "noSuchLevel" }
  | { readonly why: "noSuchRow" }
  /** The row has no detail levels to show. */
  | { readonly why: "notExpandable" }
  | { readonly why: "disposed" };

/** A refused command changed nothing: the state is the same object as before. */
export type GridReply = { readonly ok: true } | { readonly ok: false; readonly refusal: GridRefusal };

export type GridTransition = {
  readonly state: GridState;
  readonly topics: Invalidation;
  readonly notices: readonly GridNotice[];
  readonly reply: GridReply;
};

const OK: GridReply = { ok: true };

/** A grid that has fetched nothing yet. Its effects ask the adapter for its root level. */
export function createGridState(structure: GridStructure, defaultExpanded: DefaultExpanded): GridState {
  const levels = createLevels(structure, defaultExpanded);
  const state: StateWithoutEffects = {
    life: "live",
    levels,
    rows: PMap.empty<LevelId, typeof NO_ROWS>().set(rootLevelOf(levels), NO_ROWS),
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
    return effect ? finish(state, withResult(state, effect, input.result)) : unchanged(state, OK);
  }
  const applied = withCommand(state, input.command);
  return "why" in applied ? unchanged(state, { ok: false, refusal: applied }) : finish(state, applied);
}

/** Checks a command, and applies it if it stands. */
function withCommand(state: GridState, command: GridCommand): Applied | GridRefusal {
  if (state.life === "disposed") return { why: "disposed" };
  if (command.do === "dispose") return disposed(state);

  const level = levelInfo(state.levels, command.level);
  if (!level) return { why: "noSuchLevel" };
  if (command.do === "refetch") return refetched(state, level);

  const row = displayedRow(state.rows.get(level.id)!, command.row);
  if (!row) return { why: "noSuchRow" };
  if (!canExpandDetails(state.levels, level.id, row)) return { why: "notExpandable" };
  return rowExpanded(state, level.id, row.id, command.expanded);
}

/** Applies what `effect` reports. The shell gives an effect no way to report a result of another kind. */
function withResult(state: GridState, effect: GridEffect, result: GridResult): Applied {
  if (effect.kind === "outsideChanges") {
    const report = result as ResultOf["outsideChanges"];
    if (report.kind === "failed") {
      return { state, changes: [{ from: "host", error: asError(report.error) }] };
    }
    const changed = levelAt(state.levels, report.path);
    return changed ? changedOutside(state, changed) : { state, changes: [] };
  }

  const level = levelInfo(state.levels, effect.level)!;
  switch (effect.kind) {
    case "level": {
      const report = result as ResultOf["level"];
      return report.kind === "failed" ? notAttached(state, level, asError(report.error)) : attached(state, level);
    }
    case "fetch": {
      const report = result as ResultOf["fetch"];
      return report.kind === "failed"
        ? notFetched(state, level, asError(report.error))
        : fetched(state, level, report.nodes);
    }
  }
}

/** The next state, and all that follows from what changed on the way to it. */
function finish(before: GridState, { state, changes }: Applied): GridTransition {
  if (state === before && changes.length === 0) return unchanged(before, OK);
  return {
    state: { ...state, effects: recomputeEffectsOfChangedLevels(before.effects, before, state, changes) },
    topics: invalidatedBy(changes),
    notices: noticesOf(changes),
    reply: OK,
  };
}

/** The input was refused, asked for what is already so, or came too late to matter. */
function unchanged(state: GridState, reply: GridReply): GridTransition {
  return { state, topics: Invalidation.none, notices: [], reply };
}

/** An adapter may throw or reject with anything. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error("The rows could not be fetched", { cause: thrown });
}
