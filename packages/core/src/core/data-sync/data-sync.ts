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
// asked of a hidden level is owed (`withdrawFetch`, `oweFetch`), as is the
// first of a level that opens hidden (`openHidden`); a level that is shown
// again has what it owes (`resumeFetch`).
//
// A promise that a host may await waits on one fetch, which holds its id
// (`FetchOut.promiseIds`); nothing else here lists promises. A fetch that
// holds one is never withdrawn, so a hidden level has a fetch out only when a
// promise waits on it. `setLoad` is the one function by which a fetch stops
// being out. There each id it held ends, unless another fetch takes the place
// of one that was not answered, and then takes its ids too.
//
// Rows may change while a fetch for them is out. It is left to finish, and its
// answer ends it as any other does. Whoever records the answer asks first
// whether it is outdated (`isFetchOutdated`), and then for another fetch.

import { hasLoaded, isFetching, LevelPath, PMap, type PromiseId, type Stamp } from "../shared";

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
  /** The promises that end with it, oldest first. */
  readonly promiseIds: readonly PromiseId[];
};

/**
 * How a fetch that a promise waited on ended: its rows came, it failed (or
 * brought rows the grid cannot show), or its level closed or the grid was
 * disposed before it was answered.
 */
export type FetchOutcome = "ready" | "error" | "disposed";

/** What is out for a level, for the effects list. */
export type RequestsOut = {
  readonly fetches: readonly { readonly stamp: Stamp }[];
};

export type SyncChange =
  /** The list has another fetch out, or its fetch has ended. `error` is why it failed, if it did. */
  | { readonly kind: "load"; readonly error?: Error }
  /** The fetch the promise waited on was answered, or its level closed. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome };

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

/** Whether a fetch is out for the level whose rows changed after it was sent, so that another must follow its answer. */
export function isFetchOutdated(sync: DataSync, path: LevelPath): boolean {
  const load = loadAt(sync, path);
  return isLoading(load) && load.out.isOutdated;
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

/** Opens a hidden level, which owes its first fetch until it is shown. */
export function openHidden(sync: DataSync, path: LevelPath): SyncTransition {
  return setLoad(sync, path, { status: "initialOwed" });
}

/** Forgets a level and any fetch that is out for it. */
export function close(sync: DataSync, path: LevelPath): SyncTransition {
  return loadAt(sync, path) ? setLoad(sync, path, undefined) : [sync, []];
}

/** Fetches a shown level's rows now, in place of any fetch that is out for it. */
export function refetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load) return [sync, []];
  return startFetch(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/** Fetches a level's rows now, shown or hidden, in place of any fetch that is out for it. The promise `promiseId` waits on the fetch. */
export function refetchImmediate(sync: DataSync, path: LevelPath, promiseId: PromiseId): SyncTransition {
  const load = loadAt(sync, path);
  if (!load) return [sync, []];
  return startFetch(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading", [promiseId]);
}

/** A hidden level's fetch that is out is dropped, and owed until it is shown. One that a promise waits on stays out. */
export function withdrawFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  return isLoading(load) && !isAwaited(load.out) ? owe(sync, path, load) : [sync, []];
}

/**
 * A hidden level is asked to fetch: it owes a fetch until it is shown. When a
 * promise waits on the fetch that is out, that fetch stays out, and is outdated:
 * the level owes the fetch that follows its answer.
 */
export function oweFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load || isOwed(load)) return [sync, []];
  return isLoading(load) && isAwaited(load.out) ? markOutdated(sync, path, load) : owe(sync, path, load);
}

/** A level that is shown again fetches what it owes, under a new stamp. */
export function resumeFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  if (!load || !isOwed(load)) return [sync, []];
  return startFetch(sync, path, hasLoaded(load) ? "refreshing" : "initialLoading");
}

/**
 * A level's rows changed outside the grid. A fetch that is out is left to
 * finish, and is outdated, so another follows it: if each change took its
 * place, a level whose rows change faster than they can be fetched would never
 * show any.
 */
export function rowsChangedOutside(sync: DataSync, path: LevelPath): SyncTransition {
  const load = loadAt(sync, path);
  return isLoading(load) ? markOutdated(sync, path, load) : refetch(sync, path);
}

/** The fetch that was out has brought the level's rows. They are shown even when it is outdated. */
export function rowsFetched(sync: DataSync, path: LevelPath): SyncTransition {
  return setLoad(sync, path, { status: "ready" });
}

/** The fetch that was out has failed. Unless it is outdated, no other follows until someone asks or the rows change. */
export function rowsFetchFailed(sync: DataSync, path: LevelPath, error: Error): SyncTransition {
  const load = loadAt(sync, path);
  const isInitial = !load || !hasLoaded(load);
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

type LoadingList = Extract<ListLoad, { readonly out: FetchOut }>;

/** A load with a fetch out. Which statuses fetch is said once, by `isFetching`. */
function isLoading(load: ListLoad | undefined): load is LoadingList {
  return load !== undefined && isFetching(load);
}

/** Whether a promise waits on the fetch. */
function isAwaited({ promiseIds }: FetchOut): boolean {
  return promiseIds.length > 0;
}

function isOwed(load: ListLoad): boolean {
  return load.status === "initialOwed" || load.status === "refreshOwed";
}

/** The level owes a fetch in place of what it had: rows it brought, a failure, or a fetch that is out and that no promise waits on. */
function owe(sync: DataSync, path: LevelPath, load: ListLoad): SyncTransition {
  return setLoad(sync, path, { status: hasLoaded(load) ? "refreshOwed" : "initialOwed" });
}

/** The fetch that is out is left to finish, and another must follow it. */
function markOutdated(sync: DataSync, path: LevelPath, load: LoadingList): SyncTransition {
  if (load.out.isOutdated) return [sync, []];
  const out: FetchOut = { ...load.out, isOutdated: true };
  return [{ ...sync, loads: sync.loads.set(createListRef(path), { ...load, out }) }, []];
}

/** `promiseIds` are those of the command that asks for the fetch. */
function startFetch(
  sync: DataSync,
  path: LevelPath,
  status: LoadingList["status"],
  promiseIds: readonly PromiseId[] = [],
): SyncTransition {
  const { nextStamp } = sync;
  const out: FetchOut = { stamp: nextStamp, isOutdated: false, promiseIds };
  return setLoad({ ...sync, nextStamp: nextStamp + 1 }, path, { status, out });
}

/**
 * Puts `load` in place of what the list had, or nothing when its level closes.
 * Every fetch that stops being out does so here, so here it gives up the
 * promises it holds. An answer puts no fetch in `load`, so they end with it. A
 * fetch in `load` takes the place of one that was not answered, and takes its
 * promises: its rows are read later still.
 *
 * `failure` is why the fetch failed, when that is how it ended.
 */
function setLoad(sync: DataSync, path: LevelPath, load: ListLoad | undefined, failure?: Error): SyncTransition {
  const listRef = createListRef(path);
  const before = sync.loads.get(listRef);
  const promiseIds = isLoading(before) ? before.out.promiseIds : [];
  if (isLoading(load)) {
    const out: FetchOut = { ...load.out, promiseIds: [...promiseIds, ...load.out.promiseIds] };
    return [{ ...sync, loads: sync.loads.set(listRef, { ...load, out }) }, [{ kind: "load" }]];
  }
  const outcome = outcomeOf(load);
  const ended = promiseIds.map((promiseId): SyncChange => ({ kind: "promiseEnded", promiseId, outcome }));
  if (load === undefined) return [{ ...sync, loads: sync.loads.delete(listRef) }, ended];
  const change: SyncChange = { kind: "load", ...(failure ? { error: failure } : {}) };
  return [{ ...sync, loads: sync.loads.set(listRef, load) }, [change, ...ended]];
}

/** How the fetch that was out ended, from what its list has now that no fetch is out for it. */
function outcomeOf(load: Exclude<ListLoad, LoadingList> | undefined): FetchOutcome {
  switch (load?.status) {
    case "ready":
      return "ready";
    case "initialError":
    case "refreshError":
      return "error";
    // An owed fetch was withdrawn unanswered, which no promise waited on.
    case "initialOwed":
    case "refreshOwed":
    case undefined:
      return "disposed";
  }
}
