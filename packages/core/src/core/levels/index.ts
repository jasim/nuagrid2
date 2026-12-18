// Levels: which levels are open, and which rows show theirs. The only entry to
// this directory. Its functions are called as `Levels.byId(openLevels, id)`.

export * as Levels from "./levels";
export type { GridStructure, LevelsChange, LevelsTransition, OpenLevel, OpenLevels, RowQuestions } from "./levels";
