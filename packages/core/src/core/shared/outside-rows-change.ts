import type { RowKey } from "./identity";
import type { LevelPath } from "./level-path";

/**
 * What a host did to its rows outside the grid: to one level, and perhaps to
 * the levels under some of its rows. The grid knows which of them are open, and
 * fetches those again.
 *
 * - An order has another total: `{ path: orders }`.
 * - A line of order 7 has another quantity: `{ path: linesOfOrder7 }`.
 * - Order 7 came whole from a server, with its lines:
 *   `{ path: orders, changedUnder: ["7"] }`.
 */
export type OutsideRowsChange = {
  /** The level whose own rows changed: some came, went, moved or have other values. */
  readonly path: LevelPath;
  /**
   * The rows of that level that also have other rows under them now, at any
   * depth; or "all" of its rows. Left out, every row has the same rows under it
   * as before. Name a new row too: one with its key may have gone before the
   * grid could notice. A row that went need not be named.
   */
  readonly changedUnder?: readonly RowKey[] | "all";
};
