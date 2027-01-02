// Public entry point for `core/cell-range`. Re-exports what is worked out from
// the two ends of the range of highlighted cells as flat functions.

export {
  cellRangeOf,
  editableCellsOfRange,
  isCellInRange,
  rangeEndInDirection,
  rowsEnteringOrLeavingRange,
  type CellInRange,
  type CellRange,
  type RangeDirection,
} from "./cell-range";
