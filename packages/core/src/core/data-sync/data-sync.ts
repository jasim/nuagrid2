// Which fetches are out, and where each list's rows stand.
//
// It files what it holds under a list. Today every level has one list, its
// own; a level that loads in parts will add the lists of its tree parents.
// It names a level by its path and knows nothing else of it. A level's
// entries end with the level: what is fetched, or later written, for it goes
// when it closes, so a level opened again at the path starts afresh.
//
// Whether a level is shown is not known here. Whoever knows says so by which
// function it calls: a level that is hidden has its fetch withdrawn, and one
// asked of a hidden level is owed (`withdrawFetch`, `oweFetch`); a level that
// is shown again has what it owes (`resumeFetch`).

import { hasLoaded, isFetching, LevelPath, PMap, type Stamp } from "../shared";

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
  | {
      readonly status: "initialLoading" | "refreshing";
      /** The one fetch that is out. */
      readonly out: FetchOut;
    }
  | { readonly status: "ready" }
  /** The list is hidden, and fetches when it is shown. */
  | { readonly status: "initialOwed" | "refreshOwed" }
  | {
      readonly status: "initialError" | "refreshError";
      /** Why the last fetch failed. */
      readonly error: Error;
    };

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
  const load = loadAt(sync, path);
  return { fetches: isLoading(load) ? [{ stamp: load.out.stamp }] : [] };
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

/** A hidden level's fetch that is out is dropped, and owed until it is shown. */
export function withdrawFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  return isLoading(load) ? owe(sync, path, load) : [sync, []];
}

/** A hidden level is asked to fetch: it owes a fetch until it is shown. */
export function oweFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  return !load || isOwed(load) ? [sync, []] : owe(sync, path, load);
}

/** A level that is shown again fetches what it owes, under a new stamp. */
export function resumeFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load || !isOwed(load)) return [sync, []];
  return startFetch(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/**
 * A level's rows changed outside the grid. A fetch that is out is left to
 * finish and is followed by another: if each change took its place, a level
 * whose rows change faster than they can be fetched would never show any.
 */
export function rowsChangedOutside(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!isLoading(load)) return refetch(sync, path);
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

/** A load with a fetch out. Which statuses fetch is said once, by `isFetching`. */
function isLoading(load: ListLoad | undefined): load is Extract<ListLoad, { readonly out: FetchOut }> {
  return load !== undefined && isFetching(load);
}

function isOwed(load: ListLoad): boolean {
  return load.status === "initialOwed" || load.status === "refreshOwed";
}

/** The level owes a fetch in place of what it had: rows it brought, a failure, or a fetch that is out. */
function owe(sync: DataSync, path: LevelPath, load: ListLoad): SyncTransition {
  return setLoad(sync, path, { status: hasLoaded(load) ? "refreshOwed" : "initialOwed" });
}

function isOutdated(sync: DataSync, path: LevelPath): boolean {
  const load = loadAt(sync, path);
  return isLoading(load) && load.out.isOutdated;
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
