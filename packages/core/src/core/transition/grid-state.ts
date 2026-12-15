// The grid's state: made from a host's schema, then filled with the rows its
// adapter answers with.
//
// TEMPORARY (pre-core): this covers what the grid does today, which is loading
// levels of rows, drawing them and expanding them. `GridState` grows into (and
// `SelectableState` gives way to) the `DataSync`, `LevelRows`, `Levels` and
// `Cursor` states once those modules exist.

import type { SelectableState } from "../../selectors";
import { createDetailsExpansion, PMap, rootPath, type DefaultExpanded } from "../shared";
import { GRID_EFFECTS, NO_EFFECTS } from "./effects";
import { withLevelOpen, type GridStructure, type LevelsState } from "./open-levels";

export type GridState = Omit<SelectableState, "levels"> & LevelsState;

/** A grid that has fetched nothing yet. Its effects ask for the rows of its root level. */
export function createGridState(structure: GridStructure, defaultExpanded: DefaultExpanded): GridState {
  const state: GridState = {
    life: "live",
    hasUnsavedWork: false,
    levelsRevision: 0,
    cursor: { at: "none" },
    structure,
    detailsExpansion: createDetailsExpansion(defaultExpanded),
    rootLevel: 1,
    levels: PMap.empty(),
    nextLevelId: 1,
    nextStamp: 1,
    effects: GRID_EFFECTS,
  };
  return { ...state, ...withLevelOpen(state, rootPath(structure.rootLevel)).levels };
}

/** The grid after its end. It has no levels, so it keeps none of the host's rows alive, and asks for nothing. */
export function disposedState(state: GridState): GridState {
  return {
    ...state,
    life: "disposed",
    cursor: { at: "none" },
    detailsExpansion: createDetailsExpansion("none"),
    levels: PMap.empty(),
    effects: NO_EFFECTS,
  };
}
