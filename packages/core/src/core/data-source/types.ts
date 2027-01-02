// Contract that a host implements to supply and persist rows for a grid.
//
// The grid pulls rows on demand rather than receiving pushed row lists. For
// each level it opens, the grid calls `fetch` with that level's `LevelPath`,
// query and page, so the data source does not need to store per-level session
// state between calls. When rows change outside the grid, the data source notifies
// `subscribeRowsChanged` with the affected paths, and the grid fetches any of
// those levels that are open.
//
// Naming convention in this contract: "row" refers to a user-visible row in a
// level (for example `replaceRows` and `subscribeRowsChanged`), while "node"
// refers to the `RowNode` record holding that row's data (for example
// `FetchAnswer.nodes` and `NodeUpdate`).

import type { NodeArrangement, NodeTable } from "../node-table";
import type {
  CommitOperation,
  CommitResult,
  LevelPath,
  OutsideRowsChange,
  PageAnswer,
  PageRequest,
  Query,
  RowNode,
} from "../shared";

/** Stateless data adapter that reads rows, reports external changes, and optionally saves edits for a grid. */
export type DataSource = {
  /**
   * Returns the current rows of the level at `path`, either synchronously or as
   * a `Promise`. `query` says how to sort and filter them and holds the app's
   * own fields. It is `{}` when nobody asked for anything. `page` says which
   * page of the resulting list to return. It is always sent, as `{ number: 1 }`
   * when nobody asked for a page, and a data source without pages ignores it.
   *
   * To report a failure, throw or reject. The grid aborts `signal`
   * when it cancels or replaces the fetch, and it ignores any answer that
   * arrives afterward.
   */
  fetch(
    request: { readonly path: LevelPath; readonly query: Query; readonly page: PageRequest },
    signal: AbortSignal,
  ): FetchAnswer | Promise<FetchAnswer>;
  /**
   * Registers `listener` to receive an `OutsideRowsChange` whenever rows change
   * outside the grid, and returns an unsubscribe function. The data source does
   * not need to track which levels a grid has open, because the grid ignores
   * change reports for closed levels.
   */
  subscribeRowsChanged?(listener: (change: OutsideRowsChange) => void): () => void;
  /**
   * Saves `operations` for the level at `path`, either synchronously or as a
   * `Promise`. The grid calls `commit` for one level at a time and waits for
   * the previous call to settle before starting the next. `operations` has
   * every waiting write of one kind (changed cells, new rows, or removals) in
   * the level, so a paste, or a removal of many rows, is one call that can hold
   * thousands of them. Save them in one request where the server can. The grid
   * sets no limit: a server that takes only so many at a time is sent them in
   * parts by the data source. For a server that can only save one change in a
   * request, make `commit` with `commitEach`. If `commit` is omitted, rows in the
   * grid are read-only. Note that `path` may have closed since the user queued
   * the write.
   *
   * The returned array must contain exactly one `CommitResult` per entry in
   * `operations`, in the same order, and every `"saved"` result for an
   * `"insert"` must include the saved `node` with the key assigned by the data
   * source or server (an insert operation carries only `values` and optional
   * `variant`). If the return value breaks this contract or if `commit` throws
   * or rejects, the grid notifies its `error` listeners and marks every write
   * in the batch `"unclear"` with that error as the reason. If a server answer
   * is incomplete, the data source must either resolve it or return `"unclear"`
   * for that operation.
   *
   * Each `"saved"` result can optionally include updated values for the row
   * itself (`values`) and its parent master row (`masterValues`). Values saved
   * exactly as submitted do not need to be echoed or reported. For any other
   * side effect of a save (such as updated master totals, changes to other
   * rows, sort order, filter membership, tree or group placement, group counts,
   * the level's own total, or ancestor levels), report the affected level through
   * `subscribeRowsChanged` after the save completes (reporting earlier causes a
   * fetch to read pre-save rows). After a confirmed save, the grid does not
   * refetch on its own. After an `"unclear"` result, the grid marks `path` and
   * every open ancestor level stale so their rows refresh.
   */
  commit?(
    path: LevelPath,
    operations: readonly CommitOperation[],
  ): readonly CommitResult[] | Promise<readonly CommitResult[]>;
  /**
   * Static per-level capabilities keyed by level name. The grid reads this map
   * once when it starts, and any level name omitted from the map uses the
   * defaults in `LevelAbilities`.
   */
  readonly levelAbilities?: Readonly<Record<string, LevelAbilities>>;
};

/** Static capabilities declared for every level with a given level name. */
export type LevelAbilities = {
  /** Whether rows at this level can be edited, inserted, or removed. Defaults to `true` when `DataSource.commit` is provided. */
  readonly canWrite?: boolean;
};

/** Result returned by `DataSource.fetch` for a single level. */
export type FetchAnswer = {
  /**
   * The rows of this level alone (`childLevels` on returned nodes are ignored
   * during fetch). Because the grid skips re-rendering a mounted row when its
   * `RowNode` is the same object reference as in the previous answer, never
   * mutate a node in place, and instead return a new `RowNode` object whenever a row
   * changes.
   *
   * A plain `RowNode[]` array is scanned on every fetch to validate it and
   * detect changes. For large levels, keep a `NodeTable` and update it with
   * `NodeTable.update` so fetch cost scales with the number of updates rather
   * than total rows, or return a `NodeArrangement` to supply a filtered or
   * sorted view of that table.
   *
   * For tree or grouped levels, set `depth` on each node and place child or
   * member rows immediately after their parent or `"group-header"` row (for
   * example via `layOutByParentKey` or `layOutByGroups`). Filter and sort
   * before laying out, because dropping a parent row after layout places its
   * descendants under a different row.
   *
   * `"summary"` and `"static"` rows at depth `0` that end `nodes`, such as a
   * blank line and the total under it, are listed below the level's draft rows.
   * A new row that is saved goes above them.
   * `appendTotalRow` adds a total, as the last step after any layout.
   */
  readonly nodes: readonly RowNode[] | NodeTable | NodeArrangement;
  /** The page that `nodes` are. Omitted when `nodes` are all the rows of the list. */
  readonly page?: PageAnswer;
};
