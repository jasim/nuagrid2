import { describeValue } from "./check-node";
import { isRowKey, type RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import { createForEntities, type RowId } from "./row-id";
import type { SomeRows } from "./some-rows";

// ============================================================================
// Types
// ============================================================================

/**
 * What a host did to its rows outside the grid: to one level, and perhaps to
 * the levels under some of its rows. The grid knows which of them are open, and
 * fetches those again.
 *
 * - An order has another total: `{ path: orders }`.
 * - A line of order 7 has another quantity: `{ path: linesOfOrder7 }`.
 * - Order 7 came whole from a server, with its lines:
 *   `{ path: orders, changedUnderRowKeys: ["7"] }`.
 */
export type OutsideRowsChange = {
  /** The level whose own rows changed: some came, went, moved or have other values. */
  readonly path: LevelPath;
  /**
   * The rows of that level that also have other rows under them now, at any
   * depth; or "all" of its rows. Left out, every row has the same rows under it
   * as before. Name a new row too: one with its key may have gone before the
   * grid could notice. A row that went need not be named. A value the grid
   * cannot read (a key that is empty or not a string, or neither "all" nor a
   * list) is a host error, and the grid then fetches again every level open
   * under `path`, as for "all".
   */
  readonly changedUnderRowKeys?: SomeRows<RowKey>;
};

/**
 * An `OutsideRowsChange` as the grid reads it: its rows by id. Only an entity
 * has levels under it, whichever kind of entity it is, so each key names an
 * entity. `problem` is why `changedUnderRowKeys` could not be read, and then
 * `changedUnderRowIds` is "all": the host said rows under some rows of `path`
 * changed without saying which, and "all" is how `SomeRows` says that.
 */
export type CheckedOutsideRowsChange = {
  readonly path: LevelPath;
  readonly changedUnderRowIds: SomeRows<RowId>;
  readonly problem: Error | null;
};

// ============================================================================
// Reads
// ============================================================================

/**
 * `change` as the grid reads it. A host's types may not be ours, so
 * `changedUnderRowKeys` is checked to be "all" or a list of keys that are each
 * `isRowKey`.
 */
export function parse({ path, changedUnderRowKeys = NO_KEYS }: OutsideRowsChange): CheckedOutsideRowsChange {
  if (changedUnderRowKeys !== "all" && !(Array.isArray(changedUnderRowKeys) && changedUnderRowKeys.every(isRowKey))) {
    const problem = new Error(
      `The rows changed outside could not be read: changedUnderRowKeys must be "all" or a list of non-empty row keys, got ${describeValue(changedUnderRowKeys)}; every level open under the level is fetched again`,
    );
    return { path, changedUnderRowIds: "all", problem };
  }
  return { path, changedUnderRowIds: createForEntities(path, changedUnderRowKeys), problem: null };
}

// ============================================================================
// Internal
// ============================================================================

const NO_KEYS: SomeRows<RowKey> = [];
