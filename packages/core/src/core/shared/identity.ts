import type { RowId } from "./row-id";

export type ColId = string;
export type RowKey = string;
/** A cell: its row, which says its level, and its column. */
export type Coord = { readonly rowId: RowId; readonly colId: ColId };
