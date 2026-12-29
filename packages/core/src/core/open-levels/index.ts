// Public entry point for `core/open-levels`. Re-exports the `OpenLevels`
// namespace and its public types.

import type * as openLevels from "./open-levels";

export * as OpenLevels from "./open-levels";
export type OpenLevels = openLevels.OpenLevels;
export type {
  ColumnStructure,
  GridStructure,
  ExpansionQuestions,
  LevelsChange,
  LevelsTransition,
  MountedRange,
  RowQuestions,
} from "./open-levels";
