// Which fetches are out, and where each list's rows stand.
//
// It files what it holds under a list. Today every level has one list, its
// own; a level that loads in parts will add the lists of its tree parents.
// It names a level by its id and knows nothing else of it: its path is
// `OpenLevels`'. A level's entries end with the level: what is fetched, or
// later written, for it goes when it closes.

import { hasLoaded, PMap, type LevelId, type LoadStatus, type Stamp } from "../shared";

// ============================================================================
// Types
// ============================================================================

/** By convention, only the functions here read its fields or make a new one. */
export type DataSync = {
  /** An entry for each list of an open level. */
  readonly loads: PMap<ListRef, ListLoad>;
  readonly nextStamp: Stamp;
};

/** Where a list's rows stand. */
export type ListLoad = {
  readonly status: LoadStatus;
  /** Why the last fetch failed, in an error status; null otherwise. */
  readonly error: Error | null;
  /** The one fetch that is out, while the status is `initialLoading` or `refreshing`; null otherwise. */
  readonly out: FetchOut | null;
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
export function loadAt(sync: DataSync, levelId: LevelId): ListLoad | undefined {
  return sync.loads.get(createListRef(levelId));
}

/** What is out for a level. Nothing, when the level is not open here. */
export function requestsOut(sync: DataSync, levelId: LevelId): RequestsOut {
  const out = loadAt(sync, levelId)?.out;
  return { fetches: out ? [{ stamp: out.stamp }] : [] };
}

// ============================================================================
// Updates
// ============================================================================

/** Opens a level, with its first fetch out. */
export function open(sync: DataSync, levelId: LevelId): SyncTransition {
  return startFetch(sync, levelId, "initialLoading");
}

/** Forgets a level and any fetch that is out for it. */
export function close(sync: DataSync, levelId: LevelId): DataSync {
  const { loads, nextStamp } = sync;
  const next = loads.delete(createListRef(levelId));
  return next === loads ? sync : { loads: next, nextStamp };
}

/** Fetches a level's rows now, in place of any fetch that is out for it. */
export function refetch(sync: DataSync, levelId: LevelId): SyncTransition {
  const load = loadAt(sync, levelId);
  if (!load) return [sync, []];
  return startFetch(sync, levelId, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/**
 * A level's rows changed outside the grid. A fetch that is out is left to
 * finish and is followed by another: if each change took its place, a level
 * whose rows change faster than they can be fetched would never show any.
 */
export function rowsChangedOutside(sync: DataSync, levelId: LevelId): SyncTransition {
  const load = loadAt(sync, levelId);
  if (!load?.out) return refetch(sync, levelId);
  if (load.out.isOutdated) return [sync, []];
  const out: FetchOut = { ...load.out, isOutdated: true };
  return [{ ...sync, loads: sync.loads.set(createListRef(levelId), { ...load, out }) }, []];
}

/** The fetch that was out has brought the level's rows. They are shown even when others follow. */
export function rowsFetched(sync: DataSync, levelId: LevelId): SyncTransition {
  return isOutdated(sync, levelId)
    ? startFetch(sync, levelId, "refreshing")
    : setLoad(sync, levelId, { status: "ready", error: null, out: null });
}

/** The fetch that was out has failed. No other follows until someone asks, or the rows change, unless they already have. */
export function rowsFetchFailed(sync: DataSync, levelId: LevelId, error: Error): SyncTransition {
  const load = loadAt(sync, levelId);
  const isInitial = !load || !hasLoaded(load);
  if (isOutdated(sync, levelId)) return startFetch(sync, levelId, isInitial ? "initialLoading" : "refreshing", error);
  return setLoad(sync, levelId, { status: isInitial ? "initialError" : "refreshError", error, out: null }, error);
}

// ============================================================================
// Internal
// ============================================================================

/** Names one list to the maps here. A level has one list, its own; loading in parts adds the lists of tree parents. */
type ListRef = string;

/** The key of a level's own list. */
function createListRef(levelId: LevelId): ListRef {
  return `${levelId}`;
}

function isOutdated(sync: DataSync, levelId: LevelId): boolean {
  return loadAt(sync, levelId)?.out?.isOutdated === true;
}

function startFetch(
  sync: DataSync,
  levelId: LevelId,
  status: "initialLoading" | "refreshing",
  failure?: Error,
): SyncTransition {
  const { nextStamp } = sync;
  const out: FetchOut = { stamp: nextStamp, isOutdated: false };
  return setLoad({ ...sync, nextStamp: nextStamp + 1 }, levelId, { status, error: null, out }, failure);
}

function setLoad(sync: DataSync, levelId: LevelId, load: ListLoad, failure?: Error): SyncTransition {
  const change: SyncChange = { kind: "load", ...(failure ? { error: failure } : {}) };
  return [{ ...sync, loads: sync.loads.set(createListRef(levelId), load) }, [change]];
}
