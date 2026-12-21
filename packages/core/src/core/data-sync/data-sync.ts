// Which fetches are out, and where each list's rows stand.
//
// It files what it holds under a list. Today every level has one list, its
// own; a level that loads in parts will add the lists of its tree parents.
// It names a level by its path and knows nothing else of it. A level's
// entries end with the level: what is fetched, or later written, for it goes
// when it closes, so a level opened again at the path starts afresh.

import { hasLoaded, LevelPath, PMap, type Stamp } from "../shared";

// ============================================================================
// Types
// ============================================================================

/** By convention, only the functions here read its fields or make a new one. */
export type DataSync = {
  /** An entry for each list of an open level. */
  readonly loads: PMap<ListRef, ListLoad>;
  readonly nextStamp: Stamp;
};

/**
 * Where a list's rows stand. A fetch is out exactly while the list is loading,
 * and an error is kept exactly while the last fetch has failed, so no other
 * combination can be written.
 */
export type ListLoad =
  /** The one fetch that is out. */
  | { readonly status: "initialLoading" | "refreshing"; readonly out: FetchOut }
  | { readonly status: "ready" }
  /** Why the last fetch failed. No fetch is out. */
  | { readonly status: "initialError" | "refreshError"; readonly error: Error };

/** A fetch that has been sent and not answered. */
export type FetchOut = {
  /** Names the fetch. */
  readonly stamp: Stamp;
  /** The rows changed after it was sent, so what it brings may be out of date. */
  readonly isOutdated: boolean;
};

/** What is out for a level, for the effects list. */
export type RequestsOut = {
  readonly fetches: readonly { readonly stamp: Stamp }[];
};

/** The list has another fetch out, or its fetch has ended. `error` is why the one before failed, if it did. */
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

/** Where the rows of a level's own list stand, or undefined when the level is not open here. */
export function loadAt(sync: DataSync, path: LevelPath): ListLoad | undefined {
  return sync.loads.get(createListRef(path));
}

/** What is out for a level. Nothing, when the level is not open here. */
export function requestsOut(sync: DataSync, path: LevelPath): RequestsOut {
  const out = outOf(loadAt(sync, path));
  return { fetches: out ? [{ stamp: out.stamp }] : [] };
}

// ============================================================================
// Updates
// ============================================================================

/** Opens a level, with its first fetch out. */
export function open(sync: DataSync, path: LevelPath): SyncTransition {
  return startFetch(sync, path, "initialLoading");
}

/** Forgets a level and any fetch that is out for it. */
export function close(sync: DataSync, path: LevelPath): DataSync {
  const { loads, nextStamp } = sync;
  const next = loads.delete(createListRef(path));
  return next === loads ? sync : { loads: next, nextStamp };
}

/** Fetches a level's rows now, in place of any fetch that is out for it. */
export function refetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load) return [sync, []];
  return startFetch(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/**
 * A level's rows changed outside the grid. A fetch that is out is left to
 * finish and is followed by another: if each change took its place, a level
 * whose rows change faster than they can be fetched would never show any.
 */
export function rowsChangedOutside(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (load?.status !== "initialLoading" && load?.status !== "refreshing") return refetch(sync, path);
  if (load.out.isOutdated) return [sync, []];
  const out: FetchOut = { ...load.out, isOutdated: true };
  return [{ ...sync, loads: sync.loads.set(createListRef(path), { ...load, out }) }, []];
}

/** The fetch that was out has brought the level's rows. They are shown even when others follow. */
export function rowsFetched(sync: DataSync, path: LevelPath): SyncTransition {
  return isOutdated(sync, path)
    ? startFetch(sync, path, "refreshing")
    : setLoad(sync, path, { status: "ready" });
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

/** Names one list to the maps here. A level has one list, its own; loading in parts adds the lists of tree parents. */
type ListRef = string;

/** The key of a level's own list. */
function createListRef(path: LevelPath): ListRef {
  return LevelPath.serialize(path);
}

/** The fetch that is out for a list, if one is. */
function outOf(load: ListLoad | undefined): FetchOut | null {
  return load?.status === "initialLoading" || load?.status === "refreshing" ? load.out : null;
}

function isOutdated(sync: DataSync, path: LevelPath): boolean {
  return outOf(loadAt(sync, path))?.isOutdated === true;
}

function startFetch(
  sync: DataSync,
  path: LevelPath,
  status: "initialLoading" | "refreshing",
  failure?: Error,
): SyncTransition {
  const { nextStamp } = sync;
  const out: FetchOut = { stamp: nextStamp, isOutdated: false };
  return setLoad({ ...sync, nextStamp: nextStamp + 1 }, path, { status, out }, failure);
}

function setLoad(sync: DataSync, path: LevelPath, load: ListLoad, failure?: Error): SyncTransition {
  const change: SyncChange = { kind: "load", ...(failure ? { error: failure } : {}) };
  return [{ ...sync, loads: sync.loads.set(createListRef(path), load) }, [change]];
}
