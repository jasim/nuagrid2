// The grid's one pure step: a state and a command in, the next state out, with
// the topics whose views may have changed. The shell runs it and delivers the
// topics to subscribers.

import { Invalidation, scopes, topics, type LevelId } from "../../selectors";
import type { RowId, TreeNode } from "../shared";
import { rowHasDetails, withData, type GridState, type GridStructure } from "./grid-state";

export type GridCommand =
  /** Show or hide the detail levels under a row. */
  | { readonly do: "toggleDetails"; readonly level: LevelId; readonly row: RowId }
  /** Replace the rows, the structure they follow, or both. Expanded rows stay expanded. */
  | { readonly do: "setData"; readonly structure: GridStructure; readonly data: readonly TreeNode[] };

/** `ok` is false when the command does not apply, such as toggling a row that is gone. */
export type GridReply = { readonly ok: boolean };

export type GridTransition = {
  readonly state: GridState;
  readonly topics: Invalidation;
  readonly reply: GridReply;
};

export function transition(state: GridState, input: { readonly command: GridCommand }): GridTransition {
  const { command } = input;
  switch (command.do) {
    case "toggleDetails":
      return toggleDetails(state, command.level, command.row);
    case "setData":
      return setData(state, command.structure, command.data);
  }
}

function toggleDetails(state: GridState, levelId: LevelId, rowId: RowId): GridTransition {
  const level = state.levels.get(levelId);
  if (!level || !rowHasDetails(level, rowId)) {
    return { state, topics: Invalidation.none, reply: { ok: false } };
  }
  return {
    state: {
      ...state,
      expandedRows: toggled(state.expandedRows, rowId),
      levels: new Map(state.levels).set(levelId, {
        ...level,
        detailsExpanded: toggled(level.detailsExpanded, rowId),
      }),
    },
    topics: Invalidation.of(topics.row(levelId, rowId)),
    reply: { ok: true },
  };
}

function setData(state: GridState, structure: GridStructure, data: readonly TreeNode[]): GridTransition {
  if (structure === state.structure && data === state.data) {
    return { state, topics: Invalidation.none, reply: { ok: true } };
  }
  const next = withData(state, structure, data);
  const affectedLevels = new Set([...state.levels.keys(), ...next.levels.keys()]);
  return {
    state: next,
    topics: Invalidation.of(topics.grid(), topics.levels(), ...[...affectedLevels].map(scopes.levelAll)),
    reply: { ok: true },
  };
}

function toggled<T>(set: ReadonlySet<T>, item: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(item)) next.add(item);
  return next;
}
