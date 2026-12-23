// Open levels: which levels are open, and which rows show theirs. The only
// entry to this directory. Its functions are called as `OpenLevels.isOpen(openLevels, path)`.

import type * as openLevels from "./open-levels";

export * as OpenLevels from "./open-levels";
export type OpenLevels = openLevels.OpenLevels;
export type {
  ColumnStructure,
  GridStructure,
  ExpansionQuestions,
  LevelsChange,
  LevelsTransition,
  RowQuestions,
} from "./open-levels";
