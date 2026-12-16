// The grid's state, and the one function that makes the next. The only entry
// to this directory.

export type { GridStructure } from "../levels";
export type { GridNotice } from "../notices";
export type { Change, GridState, StateWithoutEffects } from "./grid-state";
export {
  createGridState,
  transition,
  type GridCommand,
  type GridInput,
  type GridRefusal,
  type GridReply,
  type GridTransition,
} from "./transition";
