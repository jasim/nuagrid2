// The grid's one pure step: a state and a command in, the next state out, with
// the topics whose views may have changed. The shell runs it and delivers the
// topics to subscribers.

import { canExpandDetails, Invalidation, scopes, topics, type LevelId } from "../../selectors";
import { displayedRowById, isDetailsExpanded, rootPath, withDetailsExpanded, type RowId, type TreeNode } from "../shared";
import { disposedState, type GridState } from "./grid-state";
import { withDetailsClosed, withDetailsOpen, withRows } from "./open-levels";

export type GridCommand =
  /** Show or hide the detail levels under a row. Its children are first read when they are shown. */
  | { readonly do: "setDetailsExpanded"; readonly level: LevelId; readonly row: RowId; readonly expanded: boolean }
  /**
   * Replace all the rows. Each stays expanded or collapsed as it was. A
   * `TreeNode` that is the same object as before is taken to say the same.
   * Rows under a collapsed row are not looked at, so what is wrong with them
   * is found when that row is expanded.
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
  const row = displayedRowById(level.displayed, rowId);
  if (!row) return refused(state, { why: "noSuchRow" });
  if (!canExpandDetails(level, row)) return refused(state, { why: "notExpandable" });
  if (isDetailsExpanded(state.detailsExpansion, rowId) === expanded) return unchanged(state);
  const next = { ...state, detailsExpansion: withDetailsExpanded(state.detailsExpansion, rowId, expanded) };
  const edit = expanded ? withDetailsOpen(next, levelId, row) : withDetailsClosed(next, levelId, rowId);
  if (!edit.ok) return refused(state, { why: "badData", message: edit.message });
  return {
    state: { ...next, ...edit.levels },
    topics: { scopes: [topics.row(levelId, rowId), ...edit.topics] },
    reply: { ok: true },
  };
}

function setData(state: GridState, data: readonly TreeNode[]): GridTransition {
  if (data === state.data) return unchanged(state);
  const edit = withRows(state, state.rootLevel, rootPath(state.structure.rootLevel), data);
  if (!edit.ok) return refused(state, { why: "badData", message: edit.message });
  return {
    state: { ...state, data, ...edit.levels },
    topics: { scopes: edit.topics },
    reply: { ok: true },
  };
}

function dispose(state: GridState): GridTransition {
  return {
    state: disposedState(state),
    topics: { scopes: [topics.grid(), topics.cursor(), ...Array.from(state.levels.keys(), scopes.levelAll)] },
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
