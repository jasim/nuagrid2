// What more than one module says about a level: its name, how its rows
// changed, and where they stand. Each module keeps its own record of a level:
// `levels` that it exists, `level-rows` its rows, `data-sync` its fetches.

import type { GridPath, RowId } from "./identity";

/** Names one opening of one level. An id is never used again. */
export type LevelId = number;

/** Which level it is, the root or a detail level, and where it is in the data. Both are fixed for its life. */
export type LevelRef = {
  readonly id: LevelId;
  readonly path: GridPath;
};

/** Names one fetch of one grid. A later fetch has a greater stamp. */
export type Stamp = number;

/** How a level's displayed rows differ from those before. */
export type RowsChange = {
  /** "values": the same rows in the same order. "order": rows came, went or moved, or became another kind. */
  readonly kind: "values" | "order";
  /** The rows that are there now and are not the same object as before: those that came, and those with other values. */
  readonly rowIds: readonly RowId[];
};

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
