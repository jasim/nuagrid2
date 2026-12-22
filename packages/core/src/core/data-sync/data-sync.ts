// The user's writes that are not saved, which requests are out, and which lists
// must be fetched again.
//
// A write is in `writes` until its answer comes, in the order the user made
// them, and is shown over the row's own value (`pendingAt`). One commit is out
// at a time for the whole grid: whatever leaves a write waiting with none out
// sends the next (`sendNextCommit`). It carries the oldest write that waits and
// the waiting writes to other cells of its row. A cell has at most one write
// that waits, since a new one takes its place. One that is sent stays, and the
// new one goes after it.
//
// A save goes into the level's rows, and into `savedMeanwhile` of a fetch that
// is out, whose rows may have been read before it. So nothing has to tell
// whether an answer already has a write in it.
//
// A level's writes outlast it: they are the user's input. The rest of what is
// here is filed under a list, and goes with its level. A level has one list, its top list; a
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

import {
  LevelPath,
  PMap,
  type CellWriteState,
  type ColId,
  type CommitOp,
  type CommitResult,
  type FetchOut,
  type PendingCell,
  type PendingWrites,
  type PromiseId,
  type RowKey,
  type Saved,
  type Stamp,
  type WriteAnswer,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** By convention, only the functions here read its fields or make a new one. */
export type DataSync = {
  /** The writes not saved, in the order the user made them. */
  readonly writes: readonly Write[];
  /** An entry for each list of an open level. */
  readonly lists: PMap<ListRef, ListSync>;
  /** The next stamp or write id. */
  readonly next: number;
};

/** A change the user made that is not saved. Its level need not be open. */
export type Write = {
  readonly id: number;
  readonly path: LevelPath;
  readonly op: CommitOp;
  readonly state: WriteState;
};

/** Whether a write waits to be sent, or is in the commit that is out. */
export type WriteState = { readonly status: "queued" } | { readonly status: "sent"; readonly stamp: Stamp };

/** A cell's new value. `row` is the row's values as last shown. */
export type CellEdit = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  readonly row: Readonly<Record<ColId, unknown>>;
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

/** What is out for the grid as a whole, for the effects list. */
export type GridRequestsOut = {
  readonly commit: CommitOut | null;
};

/** The commit that is out: writes of one level, whose results are to come in the same order. */
export type CommitOut = { readonly path: LevelPath; readonly stamp: Stamp; readonly writes: readonly CommitOp[] };

/** A cell whose pending write came, went or changed. */
export type PendingChange = { readonly path: LevelPath; readonly rowKey: RowKey; readonly colId: ColId };

export type SyncChange =
  /** A list of the level has another fetch out, or its fetch has ended. `error` is why it failed, if it did. */
  | { readonly kind: "load"; readonly path: LevelPath; readonly error?: Error }
  /** The list the promise waited for was answered, or its level closed. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome };

/**
 * The next value, the same object when nothing changed, and what follows from
 * it, to be followed in this order. `saved`, `pendingChanged` and `stale` name
 * only levels that are open here.
 */
export type SyncTransition = {
  readonly sync: DataSync;
  /** Saves the data source confirmed, for the rows of the level each names. */
  readonly saved: readonly Saved[];
  readonly pendingChanged: readonly PendingChange[];
  /** Levels with a stale list and nothing out for it. The caller calls `fetchStale` for those that are shown. */
  readonly stale: readonly LevelPath[];
  /** What changed that others can see. */
  readonly report: readonly SyncChange[];
};

// ============================================================================
// Constructors
// ============================================================================

/** No level is open, nothing is out and nothing is written. */
export function create(): DataSync {
  return { writes: [], lists: PMap.empty(), next: 1 };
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

/** The commit that is out. Costs as much as there are writes not saved. */
export function gridRequestsOut(sync: DataSync): GridRequestsOut {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return { commit: null };
  const { path, state } = sent[0];
  return { commit: { path, stamp: state.stamp, writes: sent.map(({ op }) => op) } };
}

/** What the writes of a level do to its rows. Worked out each time, at the cost of all writes not saved. */
export function pendingAt(sync: DataSync, path: LevelPath): PendingWrites {
  const cells = new Map<RowKey, Map<ColId, PendingCell>>();
  for (const { path: writePath, op } of sync.writes) {
    if (writePath !== path) continue;
    // The last write to a cell is the newest.
    entryOf(cells, op.rowKey).set(op.colId, { value: op.value, state: SAVING });
  }
  return { cells };
}

/** Whether the user would lose a write if the grid ended now. */
export function hasUnfinishedWrites(sync: DataSync): boolean {
  return sync.writes.length > 0;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * The user wrote cells of a level. Each write takes the place of one to its
 * cell that waits, and goes after one that is sent. Costs as much as there are
 * `edits` and writes not saved.
 */
export function write(sync: DataSync, path: LevelPath, edits: readonly CellEdit[]): SyncTransition {
  if (edits.length === 0) return unchanged(sync);
  const editsByCell = new Map<RowKey, Map<ColId, CellEdit>>();
  for (const edit of edits) entryOf(editsByCell, edit.rowKey).set(edit.colId, edit);

  const isReplaced = ({ path: writePath, op, state }: Write) =>
    writePath === path && state.status === "queued" && editsByCell.get(op.rowKey)?.has(op.colId) === true;
  const kept = sync.writes.filter((each) => !isReplaced(each));
  const added = [...editsByCell.values()].flatMap((byColId) => [...byColId.values()]).map(
    ({ rowKey, colId, value, row }, index): Write => ({ id: sync.next + index, path, op: { kind: "set", rowKey, colId, value, row }, state: QUEUED }),
  );
  const next = sendNextCommit({ ...sync, writes: [...kept, ...added], next: sync.next + added.length });
  return { ...unchanged(next), pendingChanged: pendingChangesOf(sync, added) };
}

/**
 * The data source answered the commit that was out, with a result for each of
 * its writes in order. A saved write leaves the list, its value goes to the rows
 * and onto the fetch that is out for them, and the next commit is sent.
 */
export function commitAnswered(sync: DataSync, results: readonly CommitResult[]): SyncTransition {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return unchanged(sync);
  const saved = sent.flatMap((each, index) => savesOf(each, results[index].value)).filter(({ path }) => isOpen(sync, path));
  const waiting = { ...sync, writes: sync.writes.filter((each) => !isSent(each)) };
  return { ...unchanged(sendNextCommit(withSavedMeanwhile(waiting, saved))), saved, pendingChanged: pendingChangesOf(sync, sent) };
}

/** Opens a level: its top list is stale, with nothing out for it. */
export function open(sync: DataSync, path: LevelPath): SyncTransition {
  return setTopList(sync, path, { load: "idle", isStale: true, waiters: [] });
}

/** Forgets a level and any fetch that is out for it. Its writes stay, and are saved in their turn. */
export function close(sync: DataSync, path: LevelPath): SyncTransition {
  const list = topListAt(sync, path);
  if (!list) return unchanged(sync);
  return { ...unchanged({ ...sync, lists: sync.lists.delete(topListOf(path)) }), report: endWaiters(list, "disposed") };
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

/** Closes every level and drops every write, for a grid that has ended. Costs as much as there are lists. */
export function dispose(sync: DataSync): SyncTransition {
  const report: SyncChange[] = [];
  sync.lists.forEach((list) => report.push(...endWaiters(list, "disposed")));
  return { ...unchanged({ ...sync, writes: [], lists: PMap.empty() }), report };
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

const QUEUED: WriteState = { status: "queued" };
const SAVING: CellWriteState = { status: "saving" };

type SentWrite = Write & { readonly state: { readonly status: "sent" } };

function isSent(write: Write): write is SentWrite {
  return write.state.status === "sent";
}

/** Sends the oldest write that waits, and the waiting writes to other cells of its row, unless a commit is out. */
function sendNextCommit(sync: DataSync): DataSync {
  const oldest = sync.writes.find(({ state }) => state.status === "queued");
  if (!oldest || sync.writes.some(isSent)) return sync;
  const state: WriteState = { status: "sent", stamp: sync.next };
  const isInCommit = (each: Write) => each.state.status === "queued" && each.path === oldest.path && each.op.rowKey === oldest.op.rowKey;
  return { ...sync, writes: sync.writes.map((each) => (isInCommit(each) ? { ...each, state } : each)), next: sync.next + 1 };
}

/** What the save of `write` puts into rows, by what the data source answered, else by what was sent. */
function savesOf({ path, op }: Write, answer: WriteAnswer = {}): readonly Saved[] {
  const saved: Saved[] = [{ kind: "values", path, rowKey: op.rowKey, values: { [op.colId]: op.value, ...answer.values } }];
  const above = LevelPath.parent(path);
  if (answer.parentValues && above) saved.push({ kind: "values", path: above.parent, rowKey: above.parentRowKey, values: answer.parentValues });
  if (answer.chromeRows) saved.push({ kind: "chromeRows", path, chromeRows: answer.chromeRows });
  return saved;
}

/** Puts each save on the fetch that is out for its level, if there is one. */
function withSavedMeanwhile(sync: DataSync, saved: readonly Saved[]): DataSync {
  let { lists } = sync;
  for (const each of saved) {
    const ref = topListOf(each.path);
    const list = lists.get(ref);
    const out = list && outOf(list.load);
    if (out) lists = lists.set(ref, { ...list, load: { out: { ...out, savedMeanwhile: [...out.savedMeanwhile, each] } } });
  }
  return lists === sync.lists ? sync : { ...sync, lists };
}

/** The cells of `writes` in levels that are open. */
function pendingChangesOf(sync: DataSync, writes: readonly Write[]): readonly PendingChange[] {
  return writes.filter(({ path }) => isOpen(sync, path)).map(({ path, op }) => ({ path, rowKey: op.rowKey, colId: op.colId }));
}

/** The map `byRow` holds for `rowKey`, made when there is none. */
function entryOf<Value>(byRow: Map<RowKey, Map<ColId, Value>>, rowKey: RowKey): Map<ColId, Value> {
  let entry = byRow.get(rowKey);
  if (!entry) byRow.set(rowKey, (entry = new Map()));
  return entry;
}

function isOpen(sync: DataSync, path: LevelPath): boolean {
  return topListAt(sync, path) !== undefined;
}

function topListAt(sync: DataSync, path: LevelPath): ListSync | undefined {
  return sync.lists.get(topListOf(path));
}

function unchanged(sync: DataSync): SyncTransition {
  return { sync, saved: [], pendingChanged: [], stale: [], report: [] };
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
  return { ...unchanged(next), stale: hasFetchToSend(list) ? [path] : [], report };
}

/** Puts a new fetch out for the level's top list, in place of any that is out, and clears its stale mark. */
function sendFetch(sync: DataSync, path: LevelPath, waiters: readonly PromiseId[]): SyncTransition {
  const stamp: Stamp = sync.next;
  const out: FetchOut = { stamp, question: { whole: true }, savedMeanwhile: [] };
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
