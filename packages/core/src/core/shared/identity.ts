import type { RowId } from "./row-id";

export type ColId = string;
/** Names a promise that a host may await. It comes from the state's `nextPromiseId`, and is held by what it waits for. */
export type PromiseId = number;
/** Names a row within its level. Only a non-empty string can be one: see `isRowKey`. */
export type RowKey = string;
/**
 * Whether `value` can be a row's key: a non-empty string. The one statement of
 * the rule. Inside the core a key that is not one is a bug, and `RowId.create`
 * and `LevelPath.child` throw; from outside it is a host's mistake, and
 * `problemWithNode` and `OutsideRowsChange.parse` say so.
 */
export function isRowKey(value: unknown): value is RowKey {
  return typeof value === "string" && value !== "";
}
/** A cell: its row, which says its level, and its column. */
export type CellCoordinate = { readonly rowId: RowId; readonly colId: ColId };
