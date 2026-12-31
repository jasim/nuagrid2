// Primitive identifier types (`ColId`, `PromiseId`, `RowKey`, `CellCoordinate`)
// and draft row-key helpers shared across core modules.

import type { RowId } from "./row-id";

// ============================================================================
// Types
// ============================================================================

/** Column identifier matching `ColumnStructure.id` within a level. */
export type ColId = string;

/** Non-empty string identifying a row within its level (validated by `isRowKey`). */
export type RowKey = string;

/** Identifies a single cell by its `RowId` (which includes its level path) and `ColId`. */
export type CellCoordinate = { readonly rowId: RowId; readonly colId: ColId };

/** Unique numeric identifier allocated from `GridState.nextPromiseId` to pair an async command reply with its `promiseEnded` notice. */
export type PromiseId = number;

// ============================================================================
// Constructors
// ============================================================================

/**
 * Creates the temporary `RowKey` for a grid-created draft or entry row using
 * `draftNumber` (from `GridState.nextDraftNumber`). The `"nuagrid2:draft:"`
 * prefix is rejected by `findProblemInNode` so draft keys can never collide with
 * data-source rows, and it is omitted from `CommitOperation` inserts because
 * the data source assigns the saved row's final key.
 */
export function createDraftKey(draftNumber: number): RowKey {
  return DRAFT_KEY_PREFIX + draftNumber;
}

// ============================================================================
// Reads
// ============================================================================

/**
 * Authoritative predicate checking that `value` is a non-empty string usable
 * as a `RowKey`. Internal constructors (`RowId.create`, `LevelPath.child`)
 * throw on invalid keys, while boundary validators (`findProblemInNode`,
 * `OutsideRowsChange.parse`) report them as host errors.
 */
export function isRowKey(value: unknown): value is RowKey {
  return typeof value === "string" && value !== "";
}

/** Returns `true` when `rowKey` uses the grid's reserved draft-key prefix (`"nuagrid2:draft:"`). */
export function isDraftKey(rowKey: RowKey): boolean {
  return rowKey.startsWith(DRAFT_KEY_PREFIX);
}

// ============================================================================
// Internal
// ============================================================================

const DRAFT_KEY_PREFIX = "nuagrid2:draft:";
