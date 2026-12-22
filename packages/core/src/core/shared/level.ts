// What more than one module says about a level: how its rows changed, and
// where they stand. A level is named by its path. Each module keeps its own
// record of a level under it: `open-levels` that it is open, `listed-rows` its
// rows, `data-sync` its fetches. Each record goes when the level closes, so a
// level opened again at the same path starts afresh.

import type { RowId } from "./row-id";
import type { SomeRows } from "./some-rows";

/** Names one fetch of one grid. A later fetch has a greater stamp. */
export type Stamp = number;

/** How a level's listed rows differ from those before. */
export type RowsChange =
  /**
   * The same rows in the same order. `rowIds` names those with other values, or
   * is "all" when there are too many to name, and some may then be as they were:
   * whoever holds some asks about those.
   */
  | { readonly kind: "values"; readonly rowIds: SomeRows<RowId> }
  /** Rows came, went or moved, or one became another kind or variant: the `RowSequence` changed. Any of them may have other values. */
  | { readonly kind: "sequence" };

/**
 * Where a level's rows stand. Until a fetch has brought rows a level is
 * "initial"; after that a fetch that is out or has failed leaves them as they were.
 * A level that is not shown owes the fetch it would have out ("initialOwed",
 * "refreshOwed"), and has it once it is shown, unless a promise waits on the
 * fetch: that one is out while the level is hidden too.
 */
export type LoadStatus =
  | "initialLoading"
  | "ready"
  | "refreshing"
  | "initialError"
  | "refreshError"
  | "initialOwed"
  | "refreshOwed";

/** What a question about the status needs: anything that shows one, such as a `LevelView`. */
type HasLoadStatus = { readonly status: LoadStatus };

/** Whether a fetch has ever brought the level's rows, however the fetches since then went. */
export function hasLoaded({ status }: HasLoadStatus): boolean {
  return status !== "initialLoading" && status !== "initialError" && status !== "initialOwed";
}

export function isFetching({ status }: HasLoadStatus): boolean {
  return status === "initialLoading" || status === "refreshing";
}
