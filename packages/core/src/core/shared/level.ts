// Cross-module level types (`Stamp`, `RowsChange`, `LoadStatus`) and load
// status predicates. Each domain slice (`open-levels`, `listed-rows`,
// `data-sync`) tracks its own per-level data under `LevelPath` and drops it
// when the level closes, except `DataSync.writes` which persists until settled.

import type { RowId } from "./row-id";
import type { SomeRows } from "./some-rows";

// ============================================================================
// Types
// ============================================================================

/** Monotonically increasing integer identifying a single fetch or commit request within a grid. */
export type Stamp = number;

/** Describes how a level's listed rows changed across an update. */
export type RowsChange =
  /**
   * Same listed rows in the same order, with updated values or pending states
   * on `rowIds` (or `"all"` when too many changed to enumerate, which may
   * include unchanged rows).
   */
  | { readonly kind: "values"; readonly rowIds: SomeRows<RowId> }
  /** Listed rows were added, removed, reordered, hidden, shown, or changed `kind`, `variant`, or `depth`, so `RowSequence` changed. */
  | { readonly kind: "sequence" };

/**
 * View-facing fetch status of an open level:
 * - `"initialLoading"` / `"initialError"`: no valid fetch answer has arrived
 *   yet (a level that opens hidden reports `"initialLoading"` until its first
 *   fetch finishes).
 * - `"ready"` / `"refreshing"` / `"refreshError"`: at least one valid fetch
 *   answer has arrived, and existing rows remain visible during refreshes and
 *   refresh errors.
 */
export type LoadStatus = "initialLoading" | "ready" | "refreshing" | "initialError" | "refreshError";

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when the level has received at least one valid fetch answer (regardless of later refreshes or errors). */
export function hasLoaded({ status }: LoadStatusCarrier): boolean {
  return status !== "initialLoading" && status !== "initialError";
}

/** Returns `true` when the level is in `"initialLoading"` or `"refreshing"` status. */
export function isFetching({ status }: LoadStatusCarrier): boolean {
  return status === "initialLoading" || status === "refreshing";
}

// ============================================================================
// Internal
// ============================================================================

type LoadStatusCarrier = { readonly status: LoadStatus };
