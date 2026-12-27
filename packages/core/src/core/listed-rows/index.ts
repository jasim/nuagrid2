// Listed rows: the rows one level lists. The only entry to this directory.
// Its functions are called as `ListedRows.byId(rows, id)`.
//
// `ListedRows` and `RowSequence` are values to ask, and not lists to walk: a
// level may have a million rows, and whoever asks needs a few.

import type * as listedRows from "./listed-rows";

export * as ListedRows from "./listed-rows";
export type ListedRows = listedRows.ListedRows;
export type { ExpandedRows, ListedRowsTransition, ReplaceNodesResult, RowReference, RowSequence } from "./listed-rows";
