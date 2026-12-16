// Level rows: the rows one level displays. The only entry to this directory.
//
// - `level-rows.ts` holds them, and says how new ones differ.
// - `parse-rows.ts`  checks what a data source answered with, and makes rows of it.

export {
  displayedRow,
  displayedRows,
  NO_ROWS,
  replaceNodes,
  rowSequence,
  type LevelRows,
  type ReplaceNodesResult,
} from "./level-rows";
