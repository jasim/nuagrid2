// Level rows: the rows one level lists. The only entry to this directory.
//
// `ListedRows` and `RowSequence` are values to ask, and not lists to
// walk: a level may have a million rows, and whoever asks needs a few. Core,
// renderers and hosts all read rows through these functions.

export {
  createLevelRows,
  listedRows,
  replaceNodes,
  rowById,
  rowCount,
  rowIdsAmong,
  rowRefsBetween,
  rowSequence,
  rowsBetween,
  type LevelRows,
  type ListedRows,
  type ReplaceNodesResult,
  type RowRef,
  type RowSequence,
} from "./level-rows";
