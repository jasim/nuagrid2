// The grid's one pure step: a state and an input in, the next state out, with
// the topics whose views may have changed and what to tell the host. An input
// is a command, or the result of an effect the state asked for. The shell runs
// it, delivers the topics to subscribers, and makes the outside work that is
// running match `state.effects`.

import { canExpandDetails, Invalidation, scopes, topics, type LevelId, type TopicScope } from "../../selectors";
import { displayedRowById, isDetailsExpanded, withDetailsExpanded, type RowId } from "../shared";
import { fetchOf, type GridResult } from "./effects";
import { disposedState, type GridState } from "./grid-state";
import {
  levelAtPath,
  withDetailsClosed,
  withDetailsOpen,
  withFetchedRows,
  withFetchFailed,
  withRefetch,
  type LevelsEdit,
} from "./open-levels";

export type GridCommand =
  /** Show or hide the detail levels under a row. Their rows are fetched when they are shown, each time. */
  | { readonly do: "setDetailsExpanded"; readonly level: LevelId; readonly row: RowId; readonly expanded: boolean }
  /** Fetch a level's rows again, as after a fetch that failed. The rows it has stay until the new ones come. */
  | { readonly do: "refetch"; readonly level: LevelId }
  /** End the grid. It lets go of its rows, and refuses every later command. */
  | { readonly do: "dispose" };

export type GridInput =
  | { readonly kind: "command"; readonly command: GridCommand }
  | { readonly kind: "result"; readonly result: GridResult };

/** Why a command did not apply. */
export type GridRefusal =
  | { readonly why: "noSuchLevel" }
  | { readonly why: "noSuchRow" }
  /** The row has no detail levels to show. */
  | { readonly why: "notExpandable" }
  | { readonly why: "disposed" };

/** A refused command changed nothing: the state is the same object as before. */
export type GridReply = { readonly ok: true } | { readonly ok: false; readonly refusal: GridRefusal };

/** Something the host should hear of, once. */
export type GridNotice = { readonly notice: "loadFailed"; readonly error: Error };

export type GridTransition = {
  readonly state: GridState;
  readonly topics: Invalidation;
  readonly notices?: readonly GridNotice[];
  readonly reply: GridReply;
};

const OK: GridReply = { ok: true };

export function transition(state: GridState, input: GridInput): GridTransition {
  if (state.life === "disposed") return refused(state, { why: "disposed" });
  return input.kind === "command" ? withCommand(state, input.command) : withResult(state, input.result);
}

function withCommand(state: GridState, command: GridCommand): GridTransition {
  switch (command.do) {
    case "setDetailsExpanded":
      return setDetailsExpanded(state, command.level, command.row, command.expanded);
    case "refetch":
      if (!state.levels.has(command.level)) return refused(state, { why: "noSuchLevel" });
      return edited(state, withRefetch(state, command.level));
    case "dispose":
      return dispose(state);
  }
}

function withResult(state: GridState, result: GridResult): GridTransition {
  if (result.kind === "rowsChangedOutside") {
    const level = levelAtPath(state, result.path);
    return level === undefined ? unchanged(state) : edited(state, withRefetch(state, level));
  }

  const { level, stamp } = result;
  const load = state.levels.get(level)?.load;
  // The level has closed, or has sent another fetch since.
  if (!load || fetchOf(load) !== stamp) return unchanged(state);
  const made = edited(
    state,
    result.kind === "rowsFetched"
      ? withFetchedRows(state, level, result.nodes)
      : withFetchFailed(state, level, asError(result.error)),
  );
  const loadAfter = made.state.levels.get(level)?.load;
  if (!loadAfter || !("error" in loadAfter)) return made;
  return { ...made, notices: [{ notice: "loadFailed", error: loadAfter.error }] };
}

function setDetailsExpanded(state: GridState, levelId: LevelId, rowId: RowId, expanded: boolean): GridTransition {
  const level = state.levels.get(levelId);
  if (!level) return refused(state, { why: "noSuchLevel" });
  const row = displayedRowById(level.displayed, rowId);
  if (!row) return refused(state, { why: "noSuchRow" });
  if (!canExpandDetails(level, row)) return refused(state, { why: "notExpandable" });
  if (isDetailsExpanded(state.detailsExpansion, rowId) === expanded) return unchanged(state);
  const next = { ...state, detailsExpansion: withDetailsExpanded(state.detailsExpansion, rowId, expanded) };
  const edit = expanded ? withDetailsOpen(next, levelId, rowId) : withDetailsClosed(next, levelId, rowId);
  return edited(next, edit, topics.row(levelId, rowId));
}

function dispose(state: GridState): GridTransition {
  const levels: TopicScope[] = [];
  state.levels.forEach((_, id) => levels.push(scopes.levelAll(id)));
  return {
    state: disposedState(state),
    topics: { scopes: [topics.grid(), topics.cursor(), ...levels] },
    reply: OK,
  };
}

/** `state` with a change to its levels. `also` are the topics of what else changed. */
function edited(state: GridState, edit: LevelsEdit, ...also: readonly TopicScope[]): GridTransition {
  return { state: { ...state, ...edit.levels }, topics: { scopes: [...also, ...edit.topics] }, reply: OK };
}

/** The input asked for what is already so, or came too late to matter. */
function unchanged(state: GridState): GridTransition {
  return { state, topics: Invalidation.none, reply: OK };
}

function refused(state: GridState, refusal: GridRefusal): GridTransition {
  return { state, topics: Invalidation.none, reply: { ok: false, refusal } };
}

/** An adapter may throw or reject with anything. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error("The rows could not be fetched", { cause: thrown });
}
