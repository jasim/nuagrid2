// What more than one module says about a level: how its rows changed, and
// where they stand. A level is named by its path. Each module keeps its own
// record of a level under it: `open-levels` that it is open, `listed-rows` its
// rows, `data-sync` its fetches. Each record goes when the level closes, so a
// level opened again at the same path starts afresh. Only the user's writes
// outlast it: `data-sync` keeps those until they are saved.

import type { RowId } from "./row-id";
import type { SomeRows } from "./some-rows";
import type { Saved } from "./writes";

/** Names one request of one grid: a fetch or a commit. A later one has a greater stamp. */
export type Stamp = number;

/** What a fetch asks for: all of a level's rows, in one answer. */
export type Question = { readonly whole: true };

/** A fetch of a level that has been sent and not answered. */
export type FetchOut = {
  readonly stamp: Stamp;
  readonly question: Question;
  /** The saves confirmed since it was sent, oldest first, to put on its rows: they may have been read before those. */
  readonly savedMeanwhile: readonly Saved[];
};

/** How a level's listed rows differ from those before. */
export type RowsChange =
  /**
   * The same rows in the same order. `rowIds` names those with other values, or
   * is "all" when there are too many to name, and some may then be as they were:
   * whoever holds some asks about those.
   */
  | { readonly kind: "values"; readonly rowIds: SomeRows<RowId> }
  /** Rows came, went or moved, or one became another kind or variant or stands at another depth, or some were hidden or listed again: the `RowSequence` changed. Any of them may have other values. */
  | { readonly kind: "sequence" };

/**
 * Where a level's rows stand. Until a fetch has been answered with rows, or with
 * none, a level is "initial"; after that a fetch that is out or has failed
 * leaves them as they were. A level that opened hidden is "initialLoading" from
 * the start, though its first fetch is sent only once it is shown: it has no
 * rows yet, and nothing has failed.
 */
export type LoadStatus = "initialLoading" | "ready" | "refreshing" | "initialError" | "refreshError";

/** What a question about the status needs: anything that shows one, such as a `LevelView`. */
type LoadStatusCarrier = { readonly status: LoadStatus };

/** Whether a fetch has ever been answered with the level's rows, however the fetches since then went. */
export function hasLoaded({ status }: LoadStatusCarrier): boolean {
  return status !== "initialLoading" && status !== "initialError";
}

export function isFetching({ status }: LoadStatusCarrier): boolean {
  return status === "initialLoading" || status === "refreshing";
}
