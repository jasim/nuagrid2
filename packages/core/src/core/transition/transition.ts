// The grid's one pure step: a state and a command in, the next state out, with
// the topics whose views may have changed. The shell runs it and delivers the
// topics to subscribers.

import { canExpandDetails, Invalidation, scopes, topics, type LevelId } from "../../selectors";
import { displayedRowById, isExpanded, withExpanded, type RowId, type TreeNode } from "../shared";
import { problemWithData } from "./check-data";
import { disposedState, withData, type GridState } from "./grid-state";

export type GridCommand =
  /** Show or hide the detail levels under a row. */
  | { readonly do: "setDetailsExpanded"; readonly level: LevelId; readonly row: RowId; readonly expanded: boolean }
  /**
   * Replace all the rows. Each stays expanded or collapsed as it was. A
   * `TreeNode` that is the same object as before is taken to say the same.
   */
  | { readonly do: "setData"; readonly data: readonly TreeNode[] }
  /** End the grid. It lets go of its rows, and refuses every later command. */
  | { readonly do: "dispose" };

/** Why a command did not apply. */
export type GridRefusal =
  | { readonly why: "noSuchLevel" }
  | { readonly why: "noSuchRow" }
  /** The row has no detail levels to show. */
  | { readonly why: "notExpandable" }
  /** The grid cannot show these rows. `message` names the first bad row and what is wrong with it. */
  | { readonly why: "badData"; readonly message: string }
  | { readonly why: "disposed" };

/** A refused command changed nothing: the state is the same object as before. */
export type GridReply = { readonly ok: true } | { readonly ok: false; readonly refusal: GridRefusal };

export type GridTransition = {
  readonly state: GridState;
  readonly topics: Invalidation;
  readonly reply: GridReply;
};

export function transition(state: GridState, input: { readonly command: GridCommand }): GridTransition {
  const { command } = input;
  if (state.life === "disposed") return refused(state, { why: "disposed" });
  switch (command.do) {
    case "setDetailsExpanded":
      return setDetailsExpanded(state, command.level, command.row, command.expanded);
    case "setData":
      return setData(state, command.data);
    case "dispose":
      return dispose(state);
  }
}

function setDetailsExpanded(state: GridState, levelId: LevelId, rowId: RowId, expanded: boolean): GridTransition {
  const level = state.levels.get(levelId);
  if (!level) return refused(state, { why: "noSuchLevel" });
  if (!displayedRowById(level.displayed, rowId)) return refused(state, { why: "noSuchRow" });
  if (!canExpandDetails(level, rowId)) return refused(state, { why: "notExpandable" });
  if (isExpanded(state.detailsExpansion, rowId) === expanded) return unchanged(state);
  return {
    state: { ...state, detailsExpansion: withExpanded(state.detailsExpansion, rowId, expanded) },
    topics: Invalidation.of(topics.row(levelId, rowId)),
    reply: { ok: true },
  };
}

function setData(state: GridState, data: readonly TreeNode[]): GridTransition {
  if (data === state.data) return unchanged(state);
  const message = problemWithData(state.structure, data);
  if (message !== null) return refused(state, { why: "badData", message });
  const next = withData(state, data);
  // `withData` hands on the same object for a level none of whose rows changed.
  const changedLevels = [...new Set([...state.levels.keys(), ...next.levels.keys()])].filter(
    (id) => state.levels.get(id) !== next.levels.get(id),
  );
  return {
    state: next,
    topics: Invalidation.of(topics.levels(), ...changedLevels.map(scopes.levelAll)),
    reply: { ok: true },
  };
}

function dispose(state: GridState): GridTransition {
  return {
    state: disposedState(state),
    topics: Invalidation.of(topics.grid(), topics.cursor(), ...[...state.levels.keys()].map(scopes.levelAll)),
    reply: { ok: true },
  };
}

/** The command asked for what is already so. */
function unchanged(state: GridState): GridTransition {
  return { state, topics: Invalidation.none, reply: { ok: true } };
}

function refused(state: GridState, refusal: GridRefusal): GridTransition {
  return { state, topics: Invalidation.none, reply: { ok: false, refusal } };
}
