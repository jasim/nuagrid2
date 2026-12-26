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

const DRAFT_KEY_PREFIX = "strata:draft:";

/**
 * The key of the row made as the grid's `draftNumber`th new row, until it is
 * saved. Commands name a row by its key alone, so a new row must never share one
 * with a row the data source gave: the form is the grid's own, and
 * `problemWithNode` refuses a node whose key has it. The key is not sent to the
 * data source, which gives the saved row its own.
 */
export function createDraftKey(draftNumber: number): RowKey {
  return DRAFT_KEY_PREFIX + draftNumber;
}

/** Whether `rowKey` has the form that `createDraftKey` keeps for rows that are not saved. */
export function isDraftKey(rowKey: RowKey): boolean {
  return rowKey.startsWith(DRAFT_KEY_PREFIX);
}

/** A cell: its row, which says its level, and its column. */
export type CellCoordinate = { readonly rowId: RowId; readonly colId: ColId };
