// The grid's state, and the one function that makes the next. The only entry
// to this directory.

export type { CursorLocation, EditReport, OpenedEdit } from "../cursor";
export type { FetchOutcome } from "../data-sync";
export type { GridStructure } from "../open-levels";
export type { DomNotice, DomRequest, GridNotice } from "../notices";
export type { GridCommand, GridRefusal } from "../requests";
export type { DraftGridState, GridChange, GridLife, GridState, SourceAbilities } from "./grid-state";
export { createGridState, transition, type GridInput, type GridReply, type GridTransition } from "./transition";
