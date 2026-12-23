// The user's writes that are not saved, which requests are out, and which lists
// must be fetched again.
//
// A write is in `writes` until its answer comes, in the order the user made
// them, and is shown over the row's own value (`pendingAt`). One commit is out
// at a time for the whole grid: whatever leaves a write waiting with none out
// sends the next (`sendNextCommit`). It carries the oldest write that waits and
// the waiting writes to other cells of its row. A cell has at most one write
// that waits or has failed, since a new one takes its place. One that is sent
// stays, and the new one goes after it.
//
// A failed write stays, marked, until the user retries it, cancels it or writes
// over it, and others go on meanwhile. One that has a newer write is dropped:
// the user already replaced it, and its value would be shown over the newer one
// once that was saved. A newer write is a later one to the same cell, or a
// later remove of the row. An unclear one may have been saved, so its level and
// those above it are marked stale. What is then fetched decides nothing about
// the write.
//
// A draft is a new row in `writes` that has not been sent: an insert, whose
// cells are written by changing its node. It is sent when it is submitted, and
// is read-only from then until its answer. So no write waits on a new row, and
// when the data source gives that row another key, nothing here names the old.
//
// A save goes into the level's rows, and into `savedMeanwhile` of a fetch that
// is out, whose rows may have been read before it. So nothing has to tell
// whether an answer already has a write in it.
//
// A save may change more than the grid was told: totals, order, what a filter
// lets through. So each level a save reaches waits in `refresh`, and is marked
// stale when its wait is over. Each save starts the wait again, so many saves
// lead to one fetch. Sending a fetch ends the wait, but one that is out already
// does not: its rows may have been read before the save. This only brings those
// other values up to date, so nothing shown is wrong if the wait never ends. No
// clock is read here: `requestsOut` asks for a timer.
//
// A level's writes outlast it: they are the user's input. The rest of what is
// here goes with its level. Fetches are filed under a list. A level has one, its
// top list; a level that loads in parts will add the lists of its tree parents.
// A level is named by its path, and nothing else is known of it but what
// `options` says of its name. No rows are held here, nor whether a list has any:
// that is Listed rows' fact.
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
// Whether a level is shown is not known here. Each update names in `stalePaths` the
// levels that have something to fetch and nothing out for it, and whoever knows
// which levels are shown calls `fetchStale` for those, and again for a level
// when it is shown. A hidden level keeps its mark, and also its fetch when one
// is out.
//
// A promise that a host may await is held by what it waits for. One for a write
// is on the write, and ends with its first answer or when it leaves the list
// unsent. One for rows is among the `waiters` of its list, which all end with
// the list's next answer. A list has waiters only while a fetch is out for it,
// since `refetchImmediate`, which adds one, sends a fetch.

import {
  LevelPath,
  PMap,
  RowId,
  type CellWriteState,
  type ColId,
  type CommitOperation,
  type CommitResult,
  type DraftRow,
  type FetchOut,
  type PendingCell,
  type PendingWrites,
  type PromiseId,
  type RowKey,
  type RowNode,
  type RowWriteState,
  type Saved,
  type Stamp,
  type WriteAnswer,
  type WriteEvent,
  type WriteFailure,
  type WriteOutcome,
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
  /** The levels that wait for their refresh. The number is another for each save that reached the level. */
  readonly refresh: PMap<LevelPath, number>;
  /** The next stamp, write id or number in `refresh`. */
  readonly next: number;
  readonly options: SyncOptions;
};

/** What Data sync is told once, for the life of the grid. */
export type SyncOptions = {
  /** How long a level waits for its refresh after the last save that reached it. Null: a save leads to no refresh. */
  readonly refreshDelayMilliseconds: number | null;
  /** By level name. A level not named has `isRefetchedOnChildWrite`. */
  readonly shapes: Readonly<Record<string, LevelShape>>;
};

/** What is so of every level of one name. */
export type LevelShape = {
  /** A save in a level under it may change its values. */
  readonly isRefetchedOnChildWrite: boolean;
};

/** A change the user made that is not saved, named by `path` and `id`. Its level need not be open. */
export type Write = {
  readonly id: number;
  readonly path: LevelPath;
  readonly operation: CommitOperation;
  readonly state: WriteState;
  /** For a remove, the row's values as last listed: `operation` does not have them, and the row may not be loaded. */
  readonly removedRowValues: Readonly<Record<ColId, unknown>> | null;
  /** The promise that ends with this write. */
  readonly promiseId: PromiseId | null;
};

/** Where a write stands. */
export type WriteState =
  /** A new row that is not submitted. It is touched once one of its cells was written, and is then unsaved work. */
  | { readonly status: "draft"; readonly origin: DraftOrigin; readonly isTouched: boolean }
  /** It waits to be sent. */
  | { readonly status: "queued" }
  /** It is in the commit that is out. */
  | { readonly status: "sent"; readonly stamp: Stamp }
  | WriteFailure;

/** A write that waits for the user. */
export type FailedWrite = Write & { readonly state: WriteFailure };

/** Who made a draft: the user, in the entry row or with "Add child", or the host. */
export type DraftOrigin = "user" | "host";

/** A cell's new value. `rowValues` is the row's values as last listed. */
export type CellEdit = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  readonly rowValues: Readonly<Record<ColId, unknown>>;
};

/** A row to remove. `rowValues` is its values as last listed. The promise `promiseId` ends with the remove. */
export type RowRemoval = {
  readonly rowKey: RowKey;
  readonly rowValues: Readonly<Record<ColId, unknown>>;
  readonly promiseId?: PromiseId;
};

/** Names one list: the level's path and the list's owner, which a top list has none of. */
export type ListRef = string;

/** Whether a fetch is out for a list, or the last one failed, or neither. */
export type ListLoad =
  | { readonly status: "idle" }
  | { readonly status: "fetching"; readonly out: FetchOut }
  /** Why the last fetch failed. */
  | { readonly status: "error"; readonly error: Error };

/**
 * How a promise that waited for rows ended: they came, the fetch failed (or
 * brought rows the grid cannot show), or the level closed or the grid was
 * disposed before it was answered.
 */
export type FetchOutcome = "ready" | "error" | "disposed";

/** What is out for a level, for the effects list. */
export type RequestsOut = {
  readonly fetches: readonly FetchOut[];
  /** The timer that is to call `refreshDue` after `delayMilliseconds`. With another `since` it is another timer, which starts from the beginning. */
  readonly timer: { readonly since: number; readonly delayMilliseconds: number } | null;
};

/** What is out for the grid as a whole, for the effects list. */
export type GridRequestsOut = {
  readonly commit: CommitOut | null;
};

/** The commit that is out: writes of one level, whose results are to come in the same order. */
export type CommitOut = {
  readonly path: LevelPath;
  readonly stamp: Stamp;
  readonly operations: readonly CommitOperation[];
};

/** A cell whose pending write came, went or changed. With `colId` null, a draft or a remove did: the whole row. */
export type PendingChange = { readonly path: LevelPath; readonly rowKey: RowKey; readonly colId: ColId | null };

/** A draft was saved under another key, so its row has another id. */
export type RowRenamed = { readonly path: LevelPath; readonly rowIdBefore: RowId; readonly rowIdAfter: RowId };

export type SyncChange =
  /** A list of the level has another fetch out, or its fetch has ended. `error` is why it failed, if it did. */
  | { readonly kind: "load"; readonly path: LevelPath; readonly error?: Error }
  /** The timer in the level's `requestsOut` was set, set again or ended. When it ends because a fetch is sent, only "load" says so. */
  | { readonly kind: "requests"; readonly path: LevelPath }
  /** What the promise waited for has ended: a list's next answer, or a write. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome | WriteOutcome }
  /** A write was answered. Its level need not be open. */
  | { readonly kind: "event"; readonly event: WriteEvent };

/**
 * The next value, the same object when nothing changed, and what follows from
 * it, to be followed in this order. All but `changes` name only levels that are
 * open here.
 */
export type SyncTransition = {
  readonly sync: DataSync;
  /** First, so that whoever holds a draft's old id has the new one when the saved row comes. */
  readonly renamed: readonly RowRenamed[];
  /** Saves the data source confirmed, for the rows of the level each names. */
  readonly saved: readonly Saved[];
  readonly pendingChanged: readonly PendingChange[];
  /** Levels with a stale list and nothing out for it. The caller calls `fetchStale` for those that are shown. */
  readonly stalePaths: readonly LevelPath[];
  /** What changed that others can see. */
  readonly changes: readonly SyncChange[];
};

// ============================================================================
// Constructors
// ============================================================================

/** No level is open, nothing is out and nothing is written. */
export function create(options: SyncOptions): DataSync {
  return { writes: [], lists: PMap.empty(), refresh: PMap.empty(), next: 1, options };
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
  const since = sync.refresh.get(path);
  const { refreshDelayMilliseconds } = sync.options;
  return {
    fetches: out ? [out] : [],
    timer:
      since === undefined || refreshDelayMilliseconds === null
        ? null
        : { since, delayMilliseconds: refreshDelayMilliseconds },
  };
}

/** The commit that is out. Costs as much as there are writes not saved. */
export function gridRequestsOut(sync: DataSync): GridRequestsOut {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return { commit: null };
  const { path, state } = sent[0];
  return { commit: { path, stamp: state.stamp, operations: sent.map(({ operation }) => operation) } };
}

/** The writes that failed, of every level, in the order the user made them. Costs as much as there are writes not saved. */
export function failedWrites(sync: DataSync): readonly FailedWrite[] {
  return sync.writes.filter(isFailed);
}

/** The write `writeId` of the level at `path`, which need not be open, or undefined once it has left the list. */
export function writeAt(sync: DataSync, path: LevelPath, writeId: number): Write | undefined {
  return sync.writes.find((each) => each.id === writeId && each.path === path);
}

/** What the writes of a level do to its rows. Worked out each time, at the cost of all writes not saved. */
export function pendingAt(sync: DataSync, path: LevelPath): PendingWrites {
  const cells = new Map<RowKey, Map<ColId, PendingCell>>();
  const removes = new Map<RowKey, RowWriteState>();
  const drafts: DraftRow[] = [];
  for (const { id: writeId, path: writePath, operation, state } of sync.writes) {
    if (writePath !== path) continue;
    switch (operation.kind) {
      case "set":
        // The last write to a cell is the newest.
        entryOf(cells, operation.rowKey).set(operation.colId, {
          writeId,
          value: operation.value,
          state: writeStateOf(state),
        });
        break;
      case "remove":
        removes.set(operation.rowKey, writeStateOf(state));
        break;
      case "insert":
        drafts.push(createDraftRow(operation.node, state));
        break;
    }
  }
  return { cells, removes, drafts };
}

/** Whether the user would lose a write if the grid ended now. A draft nobody touched is not one. Costs as much as there are writes not saved. */
export function hasUnfinishedWrites(sync: DataSync): boolean {
  return sync.writes.some(({ state }) => state.status !== "draft" || state.isTouched);
}

/** Whether no write came, went or stands elsewhere between two values. */
export function hasSameWrites(before: DataSync, after: DataSync): boolean {
  return before.writes === after.writes;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * The user wrote cells of a level. Each write takes the place of one to its
 * cell that waits or has failed, and goes after one that is sent. A cell of a
 * draft is written in the draft, which stays marked if its save failed: a retry
 * sends the row as it then is. A draft that is being saved is read-only and
 * stays as it is: the caller refuses such an edit before it comes here. Costs as
 * much as there are `edits` and writes not saved.
 */
export function write(sync: DataSync, path: LevelPath, edits: readonly CellEdit[]): SyncTransition {
  const editsByCell = new Map<RowKey, Map<ColId, CellEdit>>();
  for (const edit of edits) entryOf(editsByCell, edit.rowKey).set(edit.colId, edit);

  const writes: Write[] = [];
  const changed: Write[] = [];
  for (const each of sync.writes) {
    const editsOfRow = each.path === path ? editsByCell.get(rowKeyOf(each)) : undefined;
    if (editsOfRow && each.operation.kind === "insert") {
      editsByCell.delete(rowKeyOf(each));
      const edited = isBeingSaved(each) ? each : withCells(each, each.operation, editsOfRow);
      writes.push(edited);
      if (edited !== each) changed.push(edited);
    } else if (!(each.operation.kind === "set" && editsOfRow?.has(each.operation.colId) && !isSent(each))) {
      writes.push(each);
    }
  }
  let { next } = sync;
  for (const editsOfRow of editsByCell.values()) {
    for (const { rowKey, colId, value, rowValues } of editsOfRow.values()) {
      const added = createWrite(next++, path, { kind: "set", rowKey, colId, value, valuesBefore: rowValues }, QUEUED);
      writes.push(added);
      changed.push(added);
    }
  }
  if (changed.length === 0) return unchanged(sync);
  return { ...unchanged(sendNextCommit({ ...sync, writes, next })), pendingChanged: pendingChangesOf(sync, changed) };
}

/**
 * The user removed rows of a level. A draft is dropped, and its remove is
 * "cancelled", since there is nothing to save. One that is being saved is
 * read-only and stays, as in `write`. A failed write to a cell of a removed row
 * is dropped, since the remove is newer. The caller names each row once, and no
 * new row that is being saved: a promise given for one of those, or for the
 * first of two removals of a row, would never end. Costs as much as there are
 * `rows` and writes not saved.
 */
export function removeRows(sync: DataSync, path: LevelPath, rows: readonly RowRemoval[]): SyncTransition {
  const removalsByRow = new Map(rows.map((each) => [each.rowKey, each]));
  const kept: Write[] = [];
  const changed: Write[] = [];
  const changes: SyncChange[] = [];
  for (const each of sync.writes) {
    const removal = each.path === path ? removalsByRow.get(rowKeyOf(each)) : undefined;
    if (removal && each.operation.kind === "insert") {
      removalsByRow.delete(removal.rowKey);
      if (isBeingSaved(each)) kept.push(each);
      else {
        changed.push(each);
        changes.push(...endPromise(removal.promiseId, "cancelled"));
      }
    } else if (removal && (isFailed(each) || (each.operation.kind === "remove" && !isSent(each)))) {
      changes.push(...endPromise(each.promiseId, "cancelled"));
    } else kept.push(each);
  }
  const added = [...removalsByRow.values()].map(({ rowKey, rowValues, promiseId }, index): Write => ({
    ...createWrite(sync.next + index, path, { kind: "remove", rowKey }, QUEUED),
    removedRowValues: rowValues,
    promiseId: promiseId ?? null,
  }));
  changed.push(...added);
  if (changed.length === 0) return unchanged(sync);
  const next = sendNextCommit({ ...sync, writes: [...kept, ...added], next: sync.next + added.length });
  return { ...unchanged(next), pendingChanged: pendingChangesOf(sync, changed), changes };
}

/** Adds a new row, `node`, to a level as a draft. Its key is the draft's, which no other row has had. */
export function addDraft(
  sync: DataSync,
  path: LevelPath,
  node: RowNode,
  origin: DraftOrigin,
  rowIndex?: number,
): SyncTransition {
  const operation: CommitOperation = { kind: "insert", node, ...(rowIndex !== undefined && { rowIndex }) };
  const draft = createWrite(sync.next, path, operation, { status: "draft", origin, isTouched: false });
  return {
    ...unchanged({ ...sync, writes: [...sync.writes, draft], next: sync.next + 1 }),
    pendingChanged: pendingChangesOf(sync, [draft]),
  };
}

/**
 * Saves a new row that is not being saved: a draft, touched or not, or one whose
 * save failed. The promise `promiseId` ends with the answer. The caller refuses
 * a row that is being saved, as after the cursor left it: nothing changes here
 * then, and a promise given with it would never end.
 */
export function submitDraft(sync: DataSync, path: LevelPath, rowKey: RowKey, promiseId?: PromiseId): SyncTransition {
  const newRow = newRowAt(sync, path, rowKey);
  if (!newRow || isBeingSaved(newRow)) return unchanged(sync);
  return replaceWrite(sync, newRow, { ...newRow, state: QUEUED, promiseId: promiseId ?? null });
}

/**
 * The cursor left a draft. A touched one is saved. One nobody touched is dropped
 * if the user made it, and stays if the host did. A new row whose save failed
 * stays as it is, for the user to retry.
 */
export function leaveDraft(sync: DataSync, path: LevelPath, rowKey: RowKey): SyncTransition {
  const draft = newRowAt(sync, path, rowKey);
  if (!draft || !isDraft(draft)) return unchanged(sync);
  if (draft.state.isTouched) return submitDraft(sync, path, rowKey);
  return draft.state.origin === "user" ? replaceWrite(sync, draft, null) : unchanged(sync);
}

/** The user asks for a failed write to be saved again. It waits, at its old place in the order. */
export function retryWrite(sync: DataSync, path: LevelPath, writeId: number): SyncTransition {
  const failed = writeAt(sync, path, writeId);
  return failed && isFailed(failed) ? replaceWrite(sync, failed, { ...failed, state: QUEUED }) : unchanged(sync);
}

/** The user takes back a write that is not sent. The row's own value shows again. */
export function cancelWrite(sync: DataSync, path: LevelPath, writeId: number): SyncTransition {
  const write = writeAt(sync, path, writeId);
  if (!write || isSent(write)) return unchanged(sync);
  return { ...replaceWrite(sync, write, null), changes: endPromise(write.promiseId, "cancelled") };
}

/**
 * The data source answered the commit that was out, with exactly one result for
 * each of its writes, in order. A saved write leaves the list, and what it saved
 * goes to the rows and onto the fetch that is out for them. A failed one stays,
 * unless it has a newer write. The levels a saved write reaches wait for their
 * refresh from now; those an unclear one reaches are stale at once. Then the next
 * commit is sent.
 */
export function commitAnswered(sync: DataSync, results: readonly CommitResult[]): SyncTransition {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return unchanged(sync);
  // The shell takes a call that answers so to have failed, and gives no such answer.
  if (results.length !== sent.length)
    throw new Error(`A commit of ${sent.length} writes was answered with ${results.length} results`);
  const settled = new Map(sent.map((each, index) => [each.id, settleWrite(sync, each, results[index])]));
  const all = [...settled.values()];
  const saved = all.flatMap((each) => each.saved).filter(({ path }) => isOpen(sync, path));
  const writes = sync.writes.flatMap((each) => settled.get(each.id)?.failed ?? (isSent(each) ? [] : [each]));

  const reached = levelsReachedFrom(sync, sent[0].path);
  const isSaved = results.some(({ status }) => status === "saved");
  const isUnclear = results.some(({ status }) => status === "unclear");
  const waiting = isSaved
    ? startRefresh(withSavedMeanwhile({ ...sync, writes }, saved), reached)
    : unchanged({ ...sync, writes });
  const marked = markStaleEach(waiting.sync, isUnclear ? reached : []);
  return {
    sync: sendNextCommit(marked.sync),
    renamed: all.flatMap((each) => each.renamed).filter(({ path }) => isOpen(sync, path)),
    saved,
    pendingChanged: pendingChangesOf(sync, sent),
    stalePaths: marked.stalePaths,
    changes: [...all.flatMap((each) => each.changes), ...waiting.changes],
  };
}

/** Opens a level: its top list is stale, with nothing out for it. */
export function open(sync: DataSync, path: LevelPath): SyncTransition {
  return setTopList(sync, path, { load: IDLE_LOAD, isStale: true, waiters: [] });
}

/**
 * Forgets a level, any fetch that is out for it and its refresh. Its writes
 * stay, and are saved in their turn. No one can reach its drafts any more, so
 * each that was touched is saved, and each that was not is dropped. Costs as
 * much as there are writes not saved.
 */
export function close(sync: DataSync, path: LevelPath): SyncTransition {
  const list = topListAt(sync, path);
  if (!list) return unchanged(sync);
  const isDraftHere = (each: Write) => each.path === path && isDraft(each);
  const writes = !sync.writes.some(isDraftHere)
    ? sync.writes
    : sync.writes.flatMap((each): readonly Write[] => {
        if (each.path !== path || !isDraft(each)) return [each];
        return each.state.isTouched ? [{ ...each, state: QUEUED }] : [];
      });
  const closed = { ...sync, writes, lists: sync.lists.delete(topListOf(path)), refresh: sync.refresh.delete(path) };
  return { ...unchanged(sendNextCommit(closed)), changes: endWaiters(list, "disposed") };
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
  return endFetch(sync, path, IDLE_LOAD, "ready", { kind: "load", path });
}

/** The fetch that was out has failed. No other follows until the list is stale or someone asks. */
export function rowsFetchFailed(sync: DataSync, path: LevelPath, error: Error): SyncTransition {
  return endFetch(sync, path, { status: "error", error }, "error", { kind: "load", path, error });
}

/** The level's timer is over: its wait ends, and its rows must be asked for again. */
export function refreshDue(sync: DataSync, path: LevelPath): SyncTransition {
  if (!sync.refresh.has(path)) return unchanged(sync);
  const marked = markStale({ ...sync, refresh: sync.refresh.delete(path) }, path);
  return { ...marked, changes: [{ kind: "requests", path }] };
}

/** Closes every level and drops every write, for a grid that has ended. Costs as much as there are lists and writes not saved. */
export function dispose(sync: DataSync): SyncTransition {
  const changes: SyncChange[] = sync.writes.flatMap(({ promiseId }) => endPromise(promiseId, "disposed"));
  sync.lists.forEach((list) => changes.push(...endWaiters(list, "disposed")));
  return { ...unchanged({ ...sync, writes: [], lists: PMap.empty(), refresh: PMap.empty() }), changes };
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

const IDLE_LOAD: ListLoad = { status: "idle" };
const QUEUED: WriteState = { status: "queued" };
const SAVING = { status: "saving" } as const;

type WriteIn<Status extends WriteState["status"]> = Write & { readonly state: Extract<WriteState, { status: Status }> };

function isSent(write: Write): write is WriteIn<"sent"> {
  return write.state.status === "sent";
}

function isDraft(write: Write): write is WriteIn<"draft"> {
  return write.state.status === "draft";
}

function isFailed(write: Write): write is FailedWrite {
  return write.state.status === "refused" || write.state.status === "unclear";
}

/** It waits to be sent, or is sent. */
function isBeingSaved({ state }: Write): boolean {
  return state.status === "queued" || state.status === "sent";
}

/** The key of the row `operation` is about. */
function rowKeyOf({ operation }: Write): RowKey {
  return operation.kind === "insert" ? operation.node.rowKey : operation.rowKey;
}

function createWrite(id: number, path: LevelPath, operation: CommitOperation, state: WriteState): Write {
  return { id, path, operation, state, removedRowValues: null, promiseId: null };
}

/** The mark of a write that is not a draft: why it failed, or that it is being saved. */
function writeStateOf(state: WriteState): CellWriteState {
  return state.status === "refused" || state.status === "unclear" ? state : SAVING;
}

function createDraftRow({ rowKey, values, variant }: RowNode, state: WriteState): DraftRow {
  return {
    rowKey,
    values,
    state: state.status === "draft" ? { status: "editing" } : writeStateOf(state),
    ...(variant !== undefined && { variant }),
  };
}

/** The new row of `write`, whose operation is `operation`, with the cells `edits` written in it. */
function withCells(
  write: Write,
  operation: Extract<CommitOperation, { kind: "insert" }>,
  edits: ReadonlyMap<ColId, CellEdit>,
): Write {
  const values = { ...operation.node.values };
  for (const { colId, value } of edits.values()) values[colId] = value;
  const state: WriteState = write.state.status === "draft" ? { ...write.state, isTouched: true } : write.state;
  return { ...write, operation: { ...operation, node: { ...operation.node, values } }, state };
}

/** The write of a new row, by the key the grid gave it. */
function newRowAt(sync: DataSync, path: LevelPath, rowKey: RowKey): Write | undefined {
  return sync.writes.find(
    (each) => each.operation.kind === "insert" && each.path === path && rowKeyOf(each) === rowKey,
  );
}

/** Puts `next` in the place of `before`, or drops `before` for null, and sends the next commit if none is out. */
function replaceWrite(sync: DataSync, before: Write, next: Write | null): SyncTransition {
  const writes = sync.writes.flatMap((each) => (each !== before ? [each] : next ? [next] : []));
  return { ...unchanged(sendNextCommit({ ...sync, writes })), pendingChanged: pendingChangesOf(sync, [before]) };
}

/** Sends the oldest write that waits, and with a cell's the waiting writes to other cells of its row, unless a commit is out. */
function sendNextCommit(sync: DataSync): DataSync {
  const oldest = sync.writes.find(({ state }) => state.status === "queued");
  if (!oldest || sync.writes.some(isSent)) return sync;
  const state: WriteState = { status: "sent", stamp: sync.next };
  const isInCommit = (each: Write) =>
    each === oldest ||
    (oldest.operation.kind === "set" &&
      each.operation.kind === "set" &&
      each.state.status === "queued" &&
      each.path === oldest.path &&
      each.operation.rowKey === oldest.operation.rowKey);
  return {
    ...sync,
    writes: sync.writes.map((each) => (isInCommit(each) ? { ...each, state } : each)),
    next: sync.next + 1,
  };
}

/** What the answer to one write leads to. */
type SettledWrite = {
  /** The write as it stays in the list, when its save failed and nothing newer is there. */
  readonly failed: FailedWrite | null;
  readonly saved: readonly Saved[];
  readonly renamed: readonly RowRenamed[];
  readonly changes: readonly SyncChange[];
};

function settleWrite(sync: DataSync, write: Write, result: CommitResult): SettledWrite {
  const { id: writeId, path, operation, promiseId } = write;
  if (result.status === "saved") {
    const answer = result.value ?? {};
    const own = saveOfOperation(path, operation, answer);
    const event: SyncChange = { kind: "event", event: { kind: "writeSaved", path, writeId, operation, saved: own } };
    return {
      failed: null,
      saved: [own, ...otherSavesOf(path, answer)],
      renamed: renameOf(path, operation, own),
      changes: [event, ...endPromise(promiseId, "saved")],
    };
  }
  const failure: WriteFailure = { status: result.status, reason: result.reason };
  const ended = endPromise(promiseId, failure.status);
  if (hasNewerWrite(sync, write)) return { failed: null, saved: [], renamed: [], changes: ended };
  const event: SyncChange = { kind: "event", event: { kind: "writeFailed", path, writeId, operation, failure } };
  return { failed: { ...write, state: failure, promiseId: null }, saved: [], renamed: [], changes: [event, ...ended] };
}

/** Whether a later write is to the same cell as `write`, or removes its row. */
function hasNewerWrite(sync: DataSync, { id, path, operation }: Write): boolean {
  if (operation.kind === "insert") return false;
  const later = sync.writes.slice(sync.writes.findIndex((each) => each.id === id) + 1);
  return later.some(
    (each) =>
      each.path === path &&
      ((each.operation.kind === "remove" && each.operation.rowKey === operation.rowKey) ||
        (each.operation.kind === "set" &&
          operation.kind === "set" &&
          each.operation.rowKey === operation.rowKey &&
          each.operation.colId === operation.colId)),
  );
}

/** What the answer to a write says of other rows than its own: the master row and the chrome rows. */
function otherSavesOf(path: LevelPath, { parentValues, chromeRows }: WriteAnswer): readonly Saved[] {
  const saved: Saved[] = [];
  const above = LevelPath.parent(path);
  if (parentValues && above)
    saved.push({ kind: "values", path: above.parentPath, rowKey: above.parentRowKey, values: parentValues });
  if (chromeRows) saved.push({ kind: "chromeRows", path, chromeRows });
  return saved;
}

/** What `operation` puts into its row: what the data source answered, else what was sent. */
function saveOfOperation(path: LevelPath, operation: CommitOperation, answer: WriteAnswer): Saved {
  switch (operation.kind) {
    case "set":
      return {
        kind: "values",
        path,
        rowKey: operation.rowKey,
        values: { [operation.colId]: operation.value, ...answer.values },
      };
    case "insert":
      // The shell takes a call that answers so to have failed, and gives no such answer.
      if (!answer.node) throw new Error("A new row is saved, and the answer does not have it");
      return { kind: "insert", path, node: answer.node };
    case "remove":
      return { kind: "remove", path, rowKey: operation.rowKey };
  }
}

/** The new id of a draft that was saved as `saved` under another key. */
function renameOf(path: LevelPath, operation: CommitOperation, saved: Saved): readonly RowRenamed[] {
  if (operation.kind !== "insert" || saved.kind !== "insert" || saved.node.rowKey === operation.node.rowKey) return [];
  return [
    {
      path,
      rowIdBefore: RowId.createForEntity(path, operation.node.rowKey),
      rowIdAfter: RowId.createForEntity(path, saved.node.rowKey),
    },
  ];
}

/** The open levels a save in the level at `path` may change: its own, and each above it unless its shape says not. */
function levelsReachedFrom(sync: DataSync, path: LevelPath): readonly LevelPath[] {
  const reached = [path];
  for (let above = LevelPath.parent(path); above !== null; above = LevelPath.parent(above.parentPath)) {
    if (sync.options.shapes[LevelPath.levelName(above.parentPath)]?.isRefetchedOnChildWrite !== false)
      reached.push(above.parentPath);
  }
  return reached.filter((each) => isOpen(sync, each));
}

/** Each level of `paths` waits for its refresh, from the beginning. */
function startRefresh(sync: DataSync, paths: readonly LevelPath[]): Pick<SyncTransition, "sync" | "changes"> {
  if (sync.options.refreshDelayMilliseconds === null) return { sync, changes: [] };
  const refresh = paths.reduce((waiting, path) => waiting.set(path, sync.next), sync.refresh);
  return {
    sync: { ...sync, refresh, next: sync.next + 1 },
    changes: paths.map((path) => ({ kind: "requests", path })),
  };
}

/** `markStale` of each level of `paths`. */
function markStaleEach(sync: DataSync, paths: readonly LevelPath[]): Pick<SyncTransition, "sync" | "stalePaths"> {
  let marked = sync;
  const stalePaths: LevelPath[] = [];
  for (const path of paths) {
    const next = markStale(marked, path);
    marked = next.sync;
    stalePaths.push(...next.stalePaths);
  }
  return { sync: marked, stalePaths };
}

/** Puts each save on the fetch that is out for its level, if there is one. */
function withSavedMeanwhile(sync: DataSync, saved: readonly Saved[]): DataSync {
  let { lists } = sync;
  for (const each of saved) {
    const ref = topListOf(each.path);
    const list = lists.get(ref);
    const out = list && outOf(list.load);
    if (out)
      lists = lists.set(ref, {
        ...list,
        load: { status: "fetching", out: { ...out, savedMeanwhile: [...out.savedMeanwhile, each] } },
      });
  }
  return lists === sync.lists ? sync : { ...sync, lists };
}

/** What `writes` are about, in levels that are open. */
function pendingChangesOf(sync: DataSync, writes: readonly Write[]): readonly PendingChange[] {
  return writes
    .filter(({ path }) => isOpen(sync, path))
    .map((each) => ({
      path: each.path,
      rowKey: rowKeyOf(each),
      colId: each.operation.kind === "set" ? each.operation.colId : null,
    }));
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
  return { sync, renamed: [], saved: [], pendingChanged: [], stalePaths: [], changes: [] };
}

function outOf(load: ListLoad): FetchOut | undefined {
  return load.status === "fetching" ? load.out : undefined;
}

/** The list is stale and nothing is out for it: it is to be fetched once its level is shown. */
function hasFetchToSend({ isStale, load }: ListSync): boolean {
  return isStale && outOf(load) === undefined;
}

/** Puts `list` in place of the level's top list, and names the level in `stalePaths` when that leaves it with a fetch to send. */
function setTopList(
  sync: DataSync,
  path: LevelPath,
  list: ListSync,
  changes: readonly SyncChange[] = [],
): SyncTransition {
  const lists = sync.lists.set(topListOf(path), list);
  const next = lists === sync.lists ? sync : { ...sync, lists };
  return { ...unchanged(next), stalePaths: hasFetchToSend(list) ? [path] : [], changes };
}

/** Puts a new fetch out for the level's top list, in place of any that is out, clears its stale mark and ends its wait for a refresh. */
function sendFetch(sync: DataSync, path: LevelPath, waiters: readonly PromiseId[]): SyncTransition {
  const stamp: Stamp = sync.next;
  const out: FetchOut = { stamp, question: { whole: true }, savedMeanwhile: [] };
  return setTopList(
    { ...sync, refresh: sync.refresh.delete(path), next: stamp + 1 },
    path,
    { load: { status: "fetching", out }, isStale: false, waiters },
    [{ kind: "load", path }],
  );
}

/** The fetch that was out was answered: its list stands at `load`, and all that waited end. The stale mark stays as it is. */
function endFetch(
  sync: DataSync,
  path: LevelPath,
  load: ListLoad,
  outcome: FetchOutcome,
  change: SyncChange,
): SyncTransition {
  const list = topListAt(sync, path);
  if (!list) return unchanged(sync);
  return setTopList(sync, path, { ...list, load, waiters: [] }, [change, ...endWaiters(list, outcome)]);
}

function endWaiters({ waiters }: ListSync, outcome: FetchOutcome): readonly SyncChange[] {
  return waiters.map((promiseId): SyncChange => ({ kind: "promiseEnded", promiseId, outcome }));
}

/** The end of the promise `promiseId` of a write, if it has one. */
function endPromise(promiseId: PromiseId | null | undefined, outcome: WriteOutcome): readonly SyncChange[] {
  return promiseId == null ? [] : [{ kind: "promiseEnded", promiseId, outcome }];
}
