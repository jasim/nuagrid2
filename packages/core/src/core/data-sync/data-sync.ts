// Which fetches are out, and where each level's rows stand.
//
// It knows a level by its path, and nothing of its id, its rows or who shows
// them. That is so that what it will hold for a path, such as writes on their
// way, need not end when the level does.

import { hasLoaded, PMap, type GridPath, type Stamp } from "../shared";

/** Where a level's rows stand, with what goes with that and nothing else. */
export type LevelLoad =
  | {
      readonly status: "initialLoading" | "refreshing";
      /** The fetch that is out. */
      readonly fetch: Stamp;
      /** The rows changed after it was sent, so what it brings may be out of date. */
      readonly isOutdated: boolean;
    }
  | { readonly status: "ready" }
  | { readonly status: "initialError" | "refreshError"; readonly error: Error };

type Fields = {
  /** An entry for each level that is open here. */
  readonly loads: PMap<GridPath, LevelLoad>;
  readonly nextStamp: Stamp;
};

declare const hidden: unique symbol;
/** Read and changed only by the functions here. */
export type DataSync = { readonly [hidden]: true };
const asDataSync = (fields: Fields) => fields as unknown as DataSync;
const fieldsOf = (sync: DataSync) => sync as unknown as Fields;

/** The level has another fetch out, or its fetch has ended. `error` is why the one before failed, if it did. */
export type SyncChange = {
  readonly what: "load";
  readonly error?: Error;
};

/** The next value, the same object when nothing changed, and what changed that others can see. */
export type SyncEdit = readonly [DataSync, readonly SyncChange[]];

export const NO_SYNC: DataSync = asDataSync({ loads: PMap.empty(), nextStamp: 1 });

/** Where the rows at `path` stand, or undefined when no level is open there. */
export function loadAt(sync: DataSync, path: GridPath): LevelLoad | undefined {
  return fieldsOf(sync).loads.get(path);
}

/** Opens a level, with its first fetch out. */
export function openSync(sync: DataSync, path: GridPath): SyncEdit {
  return withFetchOut(sync, path, "initialLoading");
}

/** Forgets a level and any fetch that is out for it. */
export function closeSync(sync: DataSync, path: GridPath): DataSync {
  const { loads, nextStamp } = fieldsOf(sync);
  const next = loads.delete(path);
  return next === loads ? sync : asDataSync({ loads: next, nextStamp });
}

/** Fetches a level's rows now, in place of any fetch that is out for it. */
export function fetchAgain(sync: DataSync, path: GridPath): SyncEdit {
  const load = loadAt(sync, path);
  if (!load) return [sync, []];
  return withFetchOut(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/**
 * The rows at `path` changed outside the grid. A fetch that is out is left to
 * finish and is followed by another: if each change took its place, a level
 * whose rows change faster than they can be fetched would never show any.
 */
export function rowsChangedOutside(sync: DataSync, path: GridPath): SyncEdit {
  const load = loadAt(sync, path);
  if (!load || !("fetch" in load)) return fetchAgain(sync, path);
  if (load.isOutdated) return [sync, []];
  const { loads, nextStamp } = fieldsOf(sync);
  return [asDataSync({ loads: loads.set(path, { ...load, isOutdated: true }), nextStamp }), []];
}

/** The fetch that was out has brought the level's rows. They are shown even when others follow. */
export function fetchLanded(sync: DataSync, path: GridPath): SyncEdit {
  return isOutdated(sync, path) ? withFetchOut(sync, path, "refreshing") : withLoad(sync, path, { status: "ready" });
}

/** The fetch that was out has failed. No other follows until someone asks, or the rows change, unless they already have. */
export function fetchFailed(sync: DataSync, path: GridPath, error: Error): SyncEdit {
  const load = loadAt(sync, path);
  const isInitial = !load || !hasLoaded(load);
  if (isOutdated(sync, path)) return withFetchOut(sync, path, isInitial ? "initialLoading" : "refreshing", error);
  return withLoad(sync, path, { status: isInitial ? "initialError" : "refreshError", error }, error);
}

function isOutdated(sync: DataSync, path: GridPath): boolean {
  const load = loadAt(sync, path);
  return load !== undefined && "fetch" in load && load.isOutdated;
}

function withFetchOut(
  sync: DataSync,
  path: GridPath,
  status: "initialLoading" | "refreshing",
  failure?: Error,
): SyncEdit {
  const { loads, nextStamp } = fieldsOf(sync);
  const next = asDataSync({ loads, nextStamp: nextStamp + 1 });
  return withLoad(next, path, { status, fetch: nextStamp, isOutdated: false }, failure);
}

function withLoad(sync: DataSync, path: GridPath, load: LevelLoad, failure?: Error): SyncEdit {
  const { loads, nextStamp } = fieldsOf(sync);
  const change: SyncChange = { what: "load", ...(failure ? { error: failure } : {}) };
  return [asDataSync({ loads: loads.set(path, load), nextStamp }), [change]];
}
