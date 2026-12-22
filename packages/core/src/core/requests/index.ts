// Requests: what comes into the grid, and what it is checked into. The
// only entry to this directory.

export type { GridCommand, GridRefusal } from "./commands";
export { parseInput, type CheckedInput, type CursorDestination, type ExistingLevel, type ExpandableRow, type OpenableLevel, type ParsedInput } from "./checked-input";
