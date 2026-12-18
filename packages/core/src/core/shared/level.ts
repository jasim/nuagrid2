// What more than one module says about a level: its name, how its rows
// changed, and where they stand. Each module keeps its own record of a level:
// `open-levels` that it exists, `listed-rows` its rows, `data-sync` its fetches.

import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";

/** Names one opening of one level. An id is never used again. */
export type LevelId = number;

/** Which level it is, the root or a detail level, and where it is in the data. Both are fixed for its life. */
export type LevelRef = {
  readonly id: LevelId;
  readonly path: LevelPath;
};

/** Names one fetch of one grid. A later fetch has a greater stamp. */
export type Stamp = number;

/** How a level's listed rows differ from those before. */
export type RowsChange =
  /**
   * The same rows in the same order. `rowIds` names those with other values, or
   * is "all" when there are too many to name, and some may then be as they were:
   * whoever holds some asks about those.
   */
  | { readonly kind: "values"; readonly rowIds: readonly RowId[] | "all" }
  /** Rows came, went or moved, or one became another kind or variant: the `RowSequence` changed. Any of them may have other values. */
  | { readonly kind: "sequence" };

/**
 * Where a level's rows stand. Until a fetch has brought rows a level is
 * "initial"; after that a fetch that is out or has failed leaves them as they were.
 */
export type LoadStatus = "initialLoading" | "ready" | "refreshing" | "initialError" | "refreshError";

/** What a question about the status needs: anything that shows one, such as a `LevelView`. */
type HasLoadStatus = { readonly status: LoadStatus };

/** Whether a fetch has ever brought the level's rows, however the fetches since then went. */
export function hasLoaded({ status }: HasLoadStatus): boolean {
  return status !== "initialLoading" && status !== "initialError";
}

export function isFetching({ status }: HasLoadStatus): boolean {
  return status === "initialLoading" || status === "refreshing";
}
