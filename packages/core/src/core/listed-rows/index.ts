// Public entry point for `core/listed-rows`. Re-exports the `ListedRows`
// namespace and its public types. Callers read `ListedRows` and `RowSequence`
// through targeted lookups and range reads (such as `byId`, `between`, and
// `referencesBetween`) instead of walking every row, because a level can hold
// hundreds of thousands of rows.

import type * as listedRows from "./listed-rows";

export * as ListedRows from "./listed-rows";
export type ListedRows = listedRows.ListedRows;
export type {
  ExpandedRows,
  ListedRowsTransition,
  ReplaceNodesResult,
  RowReference,
  RowSequence,
  SiblingPlaces,
} from "./listed-rows";
