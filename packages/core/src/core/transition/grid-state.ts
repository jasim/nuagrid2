// The grid's state: made from a host's schema, then filled with its tree of rows.
//
// TEMPORARY (pre-core): this covers what the grid does today, which is drawing
// static rows and expanding them. `GridState` grows into (and `SelectableState`
// gives way to) the `DataSync`, `LevelRows`, `Levels` and `Cursor` states once
// those modules exist.

import type { SelectableState } from "../../selectors";
import { createDetailsExpansion, rootPath, type DefaultExpanded, type TreeNode } from "../shared";
import { withRows, type GridStructure, type LevelsState } from "./open-levels";

export type GridState = SelectableState &
  LevelsState & {
    readonly data: readonly TreeNode[];
  };

const NO_DATA: readonly TreeNode[] = [];

/** A grid whose root level has no rows. */
export function createGridState(structure: GridStructure, defaultExpanded: DefaultExpanded): GridState {
  const rootLevel = 1;
  const state: GridState = {
    life: "live",
    hasUnsavedWork: false,
    levelsRevision: 0,
    cursor: { at: "none" },
    structure,
    data: NO_DATA,
    detailsExpansion: createDetailsExpansion(defaultExpanded),
    rootLevel,
    levels: new Map(),
    nextLevelId: rootLevel + 1,
  };
  const made = withRows(state, rootLevel, rootPath(structure.rootLevel), NO_DATA);
  if (!made.ok) throw new Error(made.message);
  return { ...state, ...made.levels };
}

/** The grid after its end. It has no rows or levels, so it keeps none of the host's data alive. */
export function disposedState(state: GridState): GridState {
  return {
    ...state,
    life: "disposed",
    cursor: { at: "none" },
    data: NO_DATA,
    detailsExpansion: createDetailsExpansion("none"),
    levels: new Map(),
  };
}
