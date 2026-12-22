// Which fetches are out, and which lists must be fetched again.
//
// It files what it holds under a list. A level has one list, its top list; a
// level that loads in parts will add the lists of its tree parents. It names a
// level by its path and knows nothing else of it. It holds no rows, and does
// not know whether a list has any: that is Listed rows' fact.
//
// One fetch at most is out for a list. `refetchImmediate` alone sends another
// in place of the one that is out. The answer to a replaced fetch never comes
// here: its effect is gone from the state, so `transition` ignores it. That is
// why no function that takes an answer is given a stamp.
//
// `isStale` says that a list's rows must be asked for again, whatever the
// cause. Sending a fetch clears it and an answer never does, so a change that
// comes while a fetch is out is kept, and leads to one more fetch.
//
// Whether a level is shown is not known here. Each update names in `stale` the
// levels that have something to fetch and nothing out for it, and whoever knows
// which levels are shown calls `fetchStale` for those, and again for a level
// when it is shown. A hidden level keeps its mark, and also its fetch when one
// is out.
//
// A promise that a host may await is in the `waiters` of the list it waits for.
// All of them end with the list's next answer. A list has waiters only while a
// fetch is out for it, since `refetchImmediate`, which adds one, sends a fetch.

import { LevelPath, PMap, type FetchOut, type PromiseId, type Stamp } from "../shared";

// ============================================================================
// Types
// ============================================================================

/** By convention, only the functions here read its fields or make a new one. */
export type DataSync = {
  /** An entry for each list of an open level. */
  readonly lists: PMap<ListRef, ListSync>;
  /** The next stamp. */
  readonly next: number;
};

/** Names one list: the level's path and the list's owner, which a top list has none of. */
export type ListRef = string;

/** Whether a fetch is out for a list, or the last one failed, or neither. */
export type ListLoad =
  | { readonly out: FetchOut }
  /** Why the last fetch failed. */
  | { readonly error: Error }
  | "idle";

/**
 * How a promise that waited for rows ended: they came, the fetch failed (or
 * brought rows the grid cannot show), or the level closed or the grid was
 * disposed before it was answered.
 */
export type FetchOutcome = "ready" | "error" | "disposed";

/** What is out for a level, for the effects list. */
export type RequestsOut = {
  readonly fetches: readonly FetchOut[];
};

export type SyncChange =
  /** A list of the level has another fetch out, or its fetch has ended. `error` is why it failed, if it did. */
  | { readonly kind: "load"; readonly path: LevelPath; readonly error?: Error }
  /** The list the promise waited for was answered, or its level closed. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome };

/** The next value, the same object when nothing changed, and what follows from it. */
export type SyncTransition = {
  readonly sync: DataSync;
  /** Levels with a stale list and nothing out for it. The caller calls `fetchStale` for those that are shown. */
  readonly stale: readonly LevelPath[];
  /** What changed that others can see. */
  readonly report: readonly SyncChange[];
};

// ============================================================================
// Constructors
// ============================================================================

/** No level is open, and nothing is out. */
export function create(): DataSync {
  return { lists: PMap.empty(), next: 1 };
}

/** The name of the top list of the level at `path`. */
export function topListOf(path: LevelPath): ListRef {
  return LevelPath.serialize(path);
}

// ============================================================================
// Reads
// ============================================================================

/** Where a list's fetching stands, or undefined when its level is not open here. */
export function loadAt(sync: DataSync, list: ListRef): ListLoad | undefined {
  return sync.lists.get(list)?.load;
}

/** The fetch that is out for a list, or undefined when there is none. */
export function fetchOut(sync: DataSync, list: ListRef): FetchOut | undefined {
  const load = loadAt(sync, list);
  return load && outOf(load);
}

/** What is out for a level. Nothing, when the level is not open here. */
export function requestsOut(sync: DataSync, path: LevelPath): RequestsOut {
  const out = fetchOut(sync, topListOf(path));
  return { fetches: out ? [out] : [] };
}

// ============================================================================
// Updates
// ============================================================================

/** Opens a level: its top list is stale, with nothing out for it. */
export function open(sync: DataSync, path: LevelPath): SyncTransition {
  return setTopList(sync, path, { load: "idle", isStale: true, waiters: [] });
}

/** Forgets a level and any fetch that is out for it. */
export function close(sync: DataSync, path: LevelPath): SyncTransition {
  const list = topListAt(sync, path);
  if (!list) return unchanged(sync);
  return { sync: { ...sync, lists: sync.lists.delete(topListOf(path)) }, stale: [], report: endWaiters(list, "disposed") };
}

/** The level's rows must be asked for again. A fetch that is out is left to finish, and another follows it. */
export function markStale(sync: DataSync, path: LevelPath): SyncTransition {
  const list = topListAt(sync, path);
  return list ? setTopList(sync, path, list.isStale ? list : { ...list, isStale: true }) : unchanged(sync);
}

/** Fetches a level's rows now, shown or hidden, in place of any fetch that is out for it. The promise `promiseId` ends with the next answer. */
export function refetchImmediate(sync: DataSync, path: LevelPath, promiseId: PromiseId): SyncTransition {
  const list = topListAt(sync, path);
  return list ? sendFetch(sync, path, [...list.waiters, promiseId]) : unchanged(sync);
}

/** Fetches what is stale in a level, when nothing is out for it. For a level that is shown. */
export function fetchStale(sync: DataSync, path: LevelPath): SyncTransition {
  const list = topListAt(sync, path);
  return list && hasFetchToSend(list) ? sendFetch(sync, path, list.waiters) : unchanged(sync);
}

/** The fetch that was out has brought the level's rows, which Listed rows has taken in. */
export function rowsFetched(sync: DataSync, path: LevelPath): SyncTransition {
  return endFetch(sync, path, "idle", "ready", { kind: "load", path });
}

/** The fetch that was out has failed. No other follows until the list is stale or someone asks. */
export function rowsFetchFailed(sync: DataSync, path: LevelPath, error: Error): SyncTransition {
  return endFetch(sync, path, { error }, "error", { kind: "load", path, error });
}

/** Closes every level, for a grid that has ended. Costs as much as there are lists. */
export function dispose(sync: DataSync): SyncTransition {
  const report: SyncChange[] = [];
  sync.lists.forEach((list) => report.push(...endWaiters(list, "disposed")));
  return { sync: { ...sync, lists: PMap.empty() }, stale: [], report };
}

// ============================================================================
// Internal
// ============================================================================

type ListSync = {
  readonly load: ListLoad;
  /** Its rows must be asked for again. */
  readonly isStale: boolean;
  /** The promises that end with the list's next answer, oldest first. */
  readonly waiters: readonly PromiseId[];
};

function topListAt(sync: DataSync, path: LevelPath): ListSync | undefined {
  return sync.lists.get(topListOf(path));
}

function unchanged(sync: DataSync): SyncTransition {
  return { sync, stale: [], report: [] };
}

function outOf(load: ListLoad): FetchOut | undefined {
  return typeof load === "object" && "out" in load ? load.out : undefined;
}

/** The list is stale and nothing is out for it: it is to be fetched once its level is shown. */
function hasFetchToSend({ isStale, load }: ListSync): boolean {
  return isStale && outOf(load) === undefined;
}

/** Puts `list` in place of the level's top list, and names the level in `stale` when that leaves it with a fetch to send. */
function setTopList(sync: DataSync, path: LevelPath, list: ListSync, report: readonly SyncChange[] = []): SyncTransition {
  const lists = sync.lists.set(topListOf(path), list);
  const next = lists === sync.lists ? sync : { ...sync, lists };
  return { sync: next, stale: hasFetchToSend(list) ? [path] : [], report };
}

/** Puts a new fetch out for the level's top list, in place of any that is out, and clears its stale mark. */
function sendFetch(sync: DataSync, path: LevelPath, waiters: readonly PromiseId[]): SyncTransition {
  const stamp: Stamp = sync.next;
  const out: FetchOut = { stamp, question: { whole: true } };
  return setTopList({ ...sync, next: stamp + 1 }, path, { load: { out }, isStale: false, waiters }, [{ kind: "load", path }]);
}

/** The fetch that was out was answered: its list stands at `load`, and all that waited end. The stale mark stays as it is. */
function endFetch(sync: DataSync, path: LevelPath, load: ListLoad, outcome: FetchOutcome, change: SyncChange): SyncTransition {
  const list = topListAt(sync, path);
  if (!list) return unchanged(sync);
  return setTopList(sync, path, { ...list, load, waiters: [] }, [change, ...endWaiters(list, outcome)]);
}

function endWaiters({ waiters }: ListSync, outcome: FetchOutcome): readonly SyncChange[] {
  return waiters.map((promiseId): SyncChange => ({ kind: "promiseEnded", promiseId, outcome }));
}
