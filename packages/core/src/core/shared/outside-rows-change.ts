// External row-change notifications reported by `DataSource.subscribeRowsChanged`
// and runtime validation via `parse`.

import { describeValue } from "./check-node";
import { isRowKey, type RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import { createForEntities, type RowId } from "./row-id";
import type { SomeRows } from "./some-rows";

// ============================================================================
// Types
// ============================================================================

/**
 * Notification passed to `DataSource.subscribeRowsChanged` listeners when rows
 * change outside the grid. The grid marks `path` (and any open descendant
 * levels under `changedUnderRowKeys`) stale and ignores closed levels.
 *
 * Examples:
 * - An order's total changed: `{ path: orders }`
 * - A line of order 7 changed: `{ path: linesOfOrder7 }`
 * - Order 7 and its lines were reloaded together: `{ path: orders, changedUnderRowKeys: ["7"] }`
 */
export type OutsideRowsChange = {
  /** Level whose own rows changed (added, removed, reordered, or updated). */
  readonly path: LevelPath;
  /**
   * Rows in `path` whose descendant levels (at any depth) also changed, or
   * `"all"` for every row in `path`. When omitted, only `path` itself is
   * marked stale. Include newly added row keys if an earlier row with the same
   * key could have been removed before the grid observed it, while removed rows do
   * not need to be listed. If malformed at runtime, `parse` reports a host
   * error and falls back to `"all"`.
   */
  readonly changedUnderRowKeys?: SomeRows<RowKey>;
};

/** Validated `OutsideRowsChange` with `changedUnderRowKeys` converted to entity `RowId`s. When `error` is non-null, `changedUnderRowIds` falls back to `"all"`. */
export type CheckedOutsideRowsChange = {
  readonly path: LevelPath;
  readonly changedUnderRowIds: SomeRows<RowId>;
  readonly error: Error | null;
};

// ============================================================================
// Reads
// ============================================================================

/**
 * Validates `changedUnderRowKeys` (must be `"all"` or an array of valid
 * `RowKey`s) and converts keys to entity `RowId`s under `path`. Returns an
 * `error` and `changedUnderRowIds: "all"` if `changedUnderRowKeys` is invalid.
 */
export function parse({ path, changedUnderRowKeys = NO_KEYS }: OutsideRowsChange): CheckedOutsideRowsChange {
  if (changedUnderRowKeys !== "all" && !(Array.isArray(changedUnderRowKeys) && changedUnderRowKeys.every(isRowKey))) {
    const error = new Error(
      `The rows changed outside could not be read: changedUnderRowKeys must be "all" or a list of non-empty row keys, got ${describeValue(changedUnderRowKeys)}; every level open under the level is fetched again`,
    );
    return { path, changedUnderRowIds: "all", error };
  }
  return { path, changedUnderRowIds: createForEntities(path, changedUnderRowKeys), error: null };
}

// ============================================================================
// Internal
// ============================================================================

const NO_KEYS: SomeRows<RowKey> = [];
