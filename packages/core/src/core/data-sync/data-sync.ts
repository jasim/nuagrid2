// Which fetches are out, and where each level's rows stand.
//
// It knows a level by its path, and nothing of its id, its rows or who shows
// them. That is so that what it will hold for a path, such as writes on their
// way, need not end when the level does.

import { hasLoaded, PMap, type LevelPath, type Stamp } from "../shared";

// ============================================================================
// Types
// ============================================================================

/** By convention, only the functions here read its fields or make a new one. */
export type DataSync = {
  /** An entry for each level that is open here. */
  readonly loads: PMap<LevelPath, LevelLoad>;
  readonly nextStamp: Stamp;
};

/** Where a level's rows stand, with what goes with that and nothing else. */
export type LevelLoad =
  | {
      readonly status: "initialLoading" | "refreshing";
      /** Names the fetch that is out. */
      readonly stamp: Stamp;
      /** The rows changed after it was sent, so what it brings may be out of date. */
      readonly isOutdated: boolean;
    }
  | { readonly status: "ready" }
  | { readonly status: "initialError" | "refreshError"; readonly error: Error };

/** The level has another fetch out, or its fetch has ended. `error` is why the one before failed, if it did. */
export type SyncChange = {
  readonly kind: "load";
  readonly error?: Error;
};

/** The next value, the same object when nothing changed, and what changed that others can see. */
export type SyncTransition = readonly [DataSync, readonly SyncChange[]];

// ============================================================================
// Constructors
// ============================================================================

export const NO_SYNC: DataSync = { loads: PMap.empty(), nextStamp: 1 };

// ============================================================================
// Reads
// ============================================================================

/** Where the rows at `path` stand, or undefined when no level is open there. */
export function loadAt(sync: DataSync, path: LevelPath): LevelLoad | undefined {
  return sync.loads.get(path);
}

// ============================================================================
// Updates
// ============================================================================

/** Opens a level, with its first fetch out. */
export function openLevelSync(sync: DataSync, path: LevelPath): SyncTransition {
  return startFetch(sync, path, "initialLoading");
}

/** Forgets a level and any fetch that is out for it. */
export function closeLevelSync(sync: DataSync, path: LevelPath): DataSync {
  const { loads, nextStamp } = sync;
  const next = loads.delete(path);
  return next === loads ? sync : { loads: next, nextStamp };
}

/** Fetches a level's rows now, in place of any fetch that is out for it. */
export function refetchRows(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load) return [sync, []];
  return startFetch(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/**
 * The rows at `path` changed outside the grid. A fetch that is out is left to
 * finish and is followed by another: if each change took its place, a level
 * whose rows change faster than they can be fetched would never show any.
 */
export function rowsChangedOutside(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load || !("stamp" in load)) return refetchRows(sync, path);
  if (load.isOutdated) return [sync, []];
  const { loads, nextStamp } = sync;
  return [{ loads: loads.set(path, { ...load, isOutdated: true }), nextStamp }, []];
}

/** The fetch that was out has brought the level's rows. They are shown even when others follow. */
export function rowsFetched(sync: DataSync, path: LevelPath): SyncTransition {
  return isOutdated(sync, path) ? startFetch(sync, path, "refreshing") : setLoad(sync, path, { status: "ready" });
}

/** The fetch that was out has failed. No other follows until someone asks, or the rows change, unless they already have. */
export function rowsFetchFailed(sync: DataSync, path: LevelPath, error: Error): SyncTransition {
  const load = loadAt(sync, path);
  const isInitial = !load || !hasLoaded(load);
  if (isOutdated(sync, path)) return startFetch(sync, path, isInitial ? "initialLoading" : "refreshing", error);
  return setLoad(sync, path, { status: isInitial ? "initialError" : "refreshError", error }, error);
}

// ============================================================================
// Internal
// ============================================================================

function isOutdated(sync: DataSync, path: LevelPath): boolean {
  const load = loadAt(sync, path);
  return load !== undefined && "stamp" in load && load.isOutdated;
}

function startFetch(
  sync: DataSync,
  path: LevelPath,
  status: "initialLoading" | "refreshing",
  failure?: Error,
): SyncTransition {
  const { loads, nextStamp } = sync;
  const next: DataSync = { loads, nextStamp: nextStamp + 1 };
  return setLoad(next, path, { status, stamp: nextStamp, isOutdated: false }, failure);
}

function setLoad(sync: DataSync, path: LevelPath, load: LevelLoad, failure?: Error): SyncTransition {
  const { loads, nextStamp } = sync;
  const change: SyncChange = { kind: "load", ...(failure ? { error: failure } : {}) };
  return [{ loads: loads.set(path, load), nextStamp }, [change]];
}
