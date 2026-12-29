// Public entry point for `core/transition`. Re-exports `createGridState`,
// `transition`, and the core state, command, notice, and reply types.

export type { CursorLocation, EditReport, OpenedEdit } from "../cursor";
export type { FetchOutcome } from "../data-sync";
export type { GridStructure, MountedRange } from "../open-levels";
export type { DomNotice, DomRequest, GridNotice } from "../notices";
export type { GridCommand, GridRefusal } from "../requests";
export type { DraftGridState, GridChange, GridLife, GridState, SourceAbilities } from "./grid-state";
export { createGridState, transition, type GridInput, type GridReply, type GridTransition } from "./transition";
