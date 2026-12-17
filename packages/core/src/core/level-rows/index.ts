// Level rows: the rows one level displays. The only entry to this directory.
//
// `DisplayedRows` and `DisplayedRowSequence` are values to ask, and not lists to
// walk: a level may have a million rows, and whoever asks needs a few. Core,
// renderers and hosts all read rows through these functions.

export {
  createLevelRows,
  displayedAmong,
  displayedRow,
  displayedRows,
  replaceNodes,
  rowCount,
  rowRefsBetween,
  rowSequence,
  rowsBetween,
  type DisplayedRowRef,
  type DisplayedRowSequence,
  type DisplayedRows,
  type LevelRows,
  type ReplaceNodesResult,
} from "./level-rows";
