// Sync state machine for a grid: which writes are unsaved, and where each open
// level's fetch stands. It performs no I/O and stores no loaded rows.
//
// - `writes`: every unsaved cell edit, draft row and row removal in the grid, in
//   creation order. A write outlives its level, so closing a level (its master
//   row was removed or filtered out) loses no user input.
// - `levels`: the fetch status and stale mark of each open level, from `open`
//   until `close`. What is known of a fetch only while it is out is in its
//   `FetchOut`, and goes with it.
//
// Reads say what should be running, and updates record what happened:
//
//   fetchOut(sync, path)   the fetch a level waits for   -> rowsFetched / rowsFetchFailed
//   commitOut(sync)        the grid's one commit         -> commitAnswered
//   pendingAt(sync, path)  the unsaved writes to show over a level's loaded rows
//
// Example: a level opens, and the user edits a cell.
//
//   let sync = DataSync.open(DataSync.create(), orders).sync; // stale, nothing sent yet
//   sync = DataSync.fetchStale(sync, orders).sync;            // fetchOut(sync, orders) is set
//   sync = DataSync.rowsFetched(sync, orders).sync;           // and is gone again
//
//   sync = DataSync.writeCells(sync, orders, [edit]).sync;         // commitOut(sync) is set
//   sync = DataSync.commitAnswered(sync, results).sync;       // and is gone again
//
// Every update returns a `SyncTransition`: the next `sync`, and what the caller
// must carry to the rest of the grid. `GridDraft.updateSync` does that for all
// of them in one place. It also calls `fetchStale` for the `stalePaths` that are
// shown, because which levels are shown is `OpenLevels`' to know.

import {
  LevelPath,
  PersistentMap,
  RowId,
  type CellWriteState,
  type ColId,
  type CommitOperation,
  type CommitResult,
  type DraftRow,
  type PendingCell,
  type PendingRow,
  type PendingWrites,
  type PromiseId,
  type RowKey,
  type Saved,
  type Stamp,
  type WriteAnswer,
  type WriteEvent,
  type WriteFailure,
  type WriteOperation,
  type WriteOutcome,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/**
 * Immutable sync state for the grid. Read and update `DataSync` only through
 * the exported functions in this module.
 */
export type DataSync = {
  /** Unsaved writes across all levels, in creation order. */
  readonly writes: readonly Write[];
  /** Fetch and staleness state of every open level. */
  readonly levels: PersistentMap<LevelPath, LevelSync>;
  /** Next unused integer for write IDs and request stamps. */
  readonly nextSequenceId: number;
};

/** An unsaved write identified by `path` and `id`, discriminated by `kind` so `"draft"` status exists only on inserts and `removedRowValues` exists only on removals. Persists in `DataSync.writes` even after `path` closes. */
export type Write =
  | {
      readonly id: number;
      readonly path: LevelPath;
      readonly kind: "set";
      readonly operation: Extract<WriteOperation, { kind: "set" }>;
      readonly state: CommitWriteState;
      /** A cell write has no promise. */
      readonly promiseId: null;
    }
  | {
      readonly id: number;
      readonly path: LevelPath;
      readonly kind: "insert";
      readonly operation: Extract<WriteOperation, { kind: "insert" }>;
      readonly state: WriteState;
      /** Optional `PromiseId` resolved on the write's first commit result or when dropped unsent (`"cancelled"` or `"disposed"`). Cleared on failure so retries do not resolve it twice. */
      readonly promiseId: PromiseId | null;
    }
  | {
      readonly id: number;
      readonly path: LevelPath;
      readonly kind: "remove";
      readonly operation: Extract<WriteOperation, { kind: "remove" }>;
      readonly state: CommitWriteState;
      /** Row values when the removal was queued, stored here because `operation` omits them and the row may later unload. */
      readonly removedRowValues: Readonly<Record<ColId, unknown>>;
      /** Optional `PromiseId` resolved on the write's first commit result or when dropped unsent (`"cancelled"` or `"disposed"`). Cleared on failure so retries do not resolve it twice. */
      readonly promiseId: PromiseId | null;
    };

/** Status of a write that is queued, committing, or failed (never an unsubmitted draft). */
type CommitWriteState =
  /** Waiting in the queue until no other commit is in flight. */
  | { readonly status: "queued" }
  /** Included in the currently in-flight commit identified by `stamp`. */
  | { readonly status: "sent"; readonly stamp: Stamp }
  | WriteFailure;

/** Lifecycle status of an insert write, including unsubmitted `"draft"` status. */
export type WriteState =
  /** Unsubmitted new row. `isTouched` becomes true after any cell on the draft is edited, which counts the draft as unfinished work. */
  { readonly status: "draft"; readonly isTouched: boolean } | CommitWriteState;

/** A write whose commit failed (`"refused"` or `"unclear"`). Stays in `DataSync.writes` until the user retries, cancels, or overwrites it, while other queued writes continue committing. */
export type FailedWrite = WriteWithState<WriteFailure>;

/** Input for writing a single cell. `rowValues` is the row's current values at write time, passed to the commit operation as `valuesBefore`. */
export type CellEdit = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  readonly rowValues: Readonly<Record<ColId, unknown>>;
};

/** Input for removing a row. `rowValues` is the row's current values at removal time, and `promiseId` (if set) resolves when the removal finishes or is cancelled. */
export type RowRemoval = {
  readonly rowKey: RowKey;
  readonly rowValues: Readonly<Record<ColId, unknown>>;
  readonly promiseId?: PromiseId;
};

/** A fetch of all the rows of a level that has been sent and not answered. */
export type FetchOut = {
  readonly stamp: Stamp;
  /** The saves confirmed since it was sent, oldest first, to put on its rows: they may have been read before those. */
  readonly savedMeanwhile: readonly Saved[];
  /** The promises that end when it does, oldest first. A fetch that replaces it takes them over. */
  readonly promiseIds: readonly PromiseId[];
};

/** Current fetch status of an open level. */
export type LevelLoad =
  | { readonly status: "idle" }
  | { readonly status: "fetching"; readonly out: FetchOut }
  /** The last fetch failed with `error`. */
  | { readonly status: "error"; readonly error: Error };

/**
 * Outcome reported in `promiseEnded` for a row fetch:
 * - `"ready"`: freshly fetched rows arrived and were applied.
 * - `"error"`: the fetch failed or returned invalid row data.
 * - `"disposed"`: the level closed or the grid was disposed before the fetch finished.
 */
export type FetchOutcome = "ready" | "error" | "disposed";

/** In-flight commit batch for one level. `commitAnswered` expects one `CommitResult` per entry in `operations`, in the same order. */
export type CommitOut = {
  readonly path: LevelPath;
  readonly stamp: Stamp;
  readonly operations: readonly CommitOperation[];
};

/** Identifies a cell whose pending write state changed, or a whole row (`colId: null`) when a draft or removal changed. */
export type PendingChange = { readonly path: LevelPath; readonly rowKey: RowKey; readonly colId: ColId | null };

/** Recorded when a draft is saved. The data source gives the saved row its `rowKey`, so its `RowId` always changes from `rowIdBefore` to `rowIdAfter`. */
export type RowRenamed = { readonly path: LevelPath; readonly rowIdBefore: RowId; readonly rowIdAfter: RowId };

/** External change emitted by a `DataSync` update for topic invalidation and host notices. */
export type SyncChange =
  /** A fetch for `path` started or finished (`error` is set when the fetch failed). */
  | { readonly kind: "load"; readonly path: LevelPath; readonly error?: Error }
  /** A tracked fetch or write promise finished with `outcome`. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome | WriteOutcome }
  /** A commit result settled a write (`path` inside `event` may already be closed). */
  | { readonly kind: "event"; readonly event: WriteEvent };

/**
 * Result of a `DataSync` update. `sync` keeps its previous reference when
 * nothing changed. Every field except `changes` includes only levels that are
 * currently open, and callers apply `saved`, `renamed`, `pendingChanged`, and
 * `stalePaths` in that order.
 */
export type SyncTransition = {
  readonly sync: DataSync;
  /** Confirmed saves from the data source to apply to `ListedRows` before refreshing pending writes. */
  readonly saved: readonly Saved[];
  /** Saved drafts, whose rows have another `RowId`. After `saved` and before `pendingChanged` the level lists the row under both, unless the data source leaves the saved row out. */
  readonly renamed: readonly RowRenamed[];
  /** Open-level cells and rows whose pending overlay changed in `sync`. */
  readonly pendingChanged: readonly PendingChange[];
  /** Stale open levels with no fetch in flight. Because `DataSync` does not know which levels are shown, the caller calls `fetchStale` for levels that are shown (hidden levels stay marked stale until shown). */
  readonly stalePaths: readonly LevelPath[];
  /** Sync changes to wrap as `GridChange` entries for `finalize`. */
  readonly changes: readonly SyncChange[];
};

// ============================================================================
// Constructors
// ============================================================================

/** Creates an empty `DataSync` with no open levels, no in-flight requests, and no pending writes. */
export function create(): DataSync {
  return { writes: [], levels: PersistentMap.empty(), nextSequenceId: 1 };
}

// ============================================================================
// Reads
// ============================================================================

/** Returns the fetch status of `path`, or `undefined` if `path` is not open. */
export function loadAt(sync: DataSync, path: LevelPath): LevelLoad | undefined {
  return sync.levels.get(path)?.load;
}

/** Returns the in-flight fetch of `path`, or `undefined` if there is none. */
export function fetchOut(sync: DataSync, path: LevelPath): FetchOut | undefined {
  const load = loadAt(sync, path);
  return load?.status === "fetching" ? load.out : undefined;
}

/**
 * Returns the in-flight commit, or `null` if there is none. At most one commit
 * runs at a time for the entire grid: each commit batches the oldest `"queued"`
 * write with any other queued `"set"` writes on the same row, while `"insert"`
 * and `"remove"` always commit alone. Runs in `O(writes.length)`.
 */
export function commitOut(sync: DataSync): CommitOut | null {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return null;
  const { path, state } = sent[0];
  return { path, stamp: state.stamp, operations: sent.map(({ operation }) => commitOperationOf(operation)) };
}

/** Returns all failed writes across all levels in creation order. Runs in `O(writes.length)`. */
export function failedWrites(sync: DataSync): readonly FailedWrite[] {
  return sync.writes.filter(isFailed);
}

/** Finds the pending write with `writeId` for `path` (even if `path` is closed), or returns `undefined` if no matching write exists. */
export function writeAt(sync: DataSync, path: LevelPath, writeId: number): Write | undefined {
  return sync.writes.find((each) => each.id === writeId && each.path === path);
}

/** Builds the `PendingWrites` overlay (pending cell values, pending removals, and drafts) for `path`. Computed on demand in `O(writes.length)`. */
export function pendingAt(sync: DataSync, path: LevelPath): PendingWrites {
  const cells = new Map<RowKey, Map<ColId, PendingCell>>();
  const removes = new Map<RowKey, PendingRow>();
  const drafts: DraftRow[] = [];
  for (const each of sync.writes) {
    if (each.path !== path) continue;
    switch (each.kind) {
      case "set":
        // Later entries in `sync.writes` overwrite earlier ones for the same cell because writes are stored in creation order.
        getOrCreateEntry(cells, each.operation.rowKey).set(each.operation.colId, {
          writeId: each.id,
          value: each.operation.value,
          state: pendingWriteStateOf(each.state),
        });
        break;
      case "remove":
        removes.set(each.operation.rowKey, { writeId: each.id, state: pendingWriteStateOf(each.state) });
        break;
      case "insert":
        drafts.push(createDraftRow(each));
        break;
    }
  }
  return { cells, removes, drafts };
}

/** Returns true if any write would be lost on disposal (all non-draft writes plus drafts with `isTouched: true`). Runs in `O(writes.length)`. */
export function hasUnfinishedWrites(sync: DataSync): boolean {
  return sync.writes.some(({ state }) => state.status !== "draft" || state.isTouched);
}

/** Returns true when `before` and `after` share the exact same `writes` array reference (no write was added, removed, or changed). */
export function hasSameWrites(before: DataSync, after: DataSync): boolean {
  return before.writes === after.writes;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Queues cell writes (`edits`) for `path` and starts the next commit if none is
 * in flight. A cell has at most one queued or failed write because each edit
 * replaces an existing queued or failed write to the same cell, and queues
 * behind an in-flight `"sent"` write. Edits targeting a draft row update the
 * draft's own values directly rather than adding separate `"set"` writes
 * (preserving any failure status so a later retry sends the updated values),
 * while drafts currently queued or sent are read-only and ignored here (callers
 * validate that beforehand). Runs in `O(edits.length + writes.length)`.
 */
export function writeCells(sync: DataSync, path: LevelPath, edits: readonly CellEdit[]): SyncTransition {
  // Edits that still require new `"set"` writes. Edits targeting an existing draft are removed from this map in the loop below.
  const remainingEdits = new Map<RowKey, Map<ColId, CellEdit>>();
  for (const edit of edits) getOrCreateEntry(remainingEdits, edit.rowKey).set(edit.colId, edit);

  const kept: Write[] = [];
  const editedDrafts: Write[] = [];
  for (const existing of sync.writes) {
    const rowKey = existing.operation.rowKey;
    const editsOfRow = existing.path === path ? remainingEdits.get(rowKey) : undefined;
    if (!editsOfRow) {
      kept.push(existing);
      continue;
    }

    // Draft rows store cell values directly on their `"insert"` write, so edits update the draft in place and are removed from `remainingEdits`.
    if (existing.kind === "insert") {
      remainingEdits.delete(rowKey);
      if (isBeingSaved(existing)) {
        kept.push(existing);
      } else {
        const editedDraft = withCells(existing, editsOfRow);
        kept.push(editedDraft);
        editedDrafts.push(editedDraft);
      }
      continue;
    }

    // Drop any unsent `"set"` write for a cell being overwritten so only the newer edit commits.
    const isSameCell = existing.kind === "set" && editsOfRow.has(existing.operation.colId);
    const isReplaced = isSameCell && !isSent(existing);
    if (!isReplaced) kept.push(existing);
  }

  const added = [...remainingEdits.values()]
    .flatMap((editsOfRow) => [...editsOfRow.values()])
    .map((edit, index) => createSetWrite(sync.nextSequenceId + index, path, edit));
  // Replaced writes are omitted from `changed` because the replacement write in `added` already covers the same `(path, rowKey, colId)`.
  const changed = [...editedDrafts, ...added];
  if (changed.length === 0) return unchanged(sync);
  const next = sendNextCommit({
    ...sync,
    writes: [...kept, ...added],
    nextSequenceId: sync.nextSequenceId + added.length,
  });
  return { ...unchanged(next), pendingChanged: pendingChangesOf(sync, changed) };
}

/**
 * Queues row `removals` for `path` and starts the next commit if none is
 * in flight. Removing an unsubmitted or failed draft drops the draft and ends
 * the removal's promise as `"cancelled"` because nothing needs to be committed,
 * while a draft currently queued or sent is read-only and left unchanged. Any
 * failed write on a removed row (or unsent duplicate removal) is dropped,
 * ending its promise as `"cancelled"`. Callers must list each `rowKey` at most
 * once and omit drafts currently being saved so every supplied `promiseId`
 * resolves. Runs in `O(removals.length + writes.length)`.
 */
export function removeRows(sync: DataSync, path: LevelPath, removals: readonly RowRemoval[]): SyncTransition {
  // Removals that still require new `"remove"` writes. Removals targeting a draft are removed from this map in the loop below.
  const remainingRemovals = new Map(removals.map((removal) => [removal.rowKey, removal]));

  const kept: Write[] = [];
  const droppedDrafts: Write[] = [];
  const changes: SyncChange[] = [];
  for (const existing of sync.writes) {
    const rowKey = existing.operation.rowKey;
    const removal = existing.path === path ? remainingRemovals.get(rowKey) : undefined;
    if (!removal) {
      kept.push(existing);
      continue;
    }

    // Draft rows do not exist in the data source yet, so removing an unsaved draft drops it locally and cancels the removal promise.
    if (existing.kind === "insert") {
      remainingRemovals.delete(rowKey);
      if (isBeingSaved(existing)) {
        kept.push(existing);
      } else {
        droppedDrafts.push(existing);
        changes.push(...endPromise(removal.promiseId, "cancelled"));
      }
      continue;
    }

    // Drop any failed write or queued `"remove"` for this row because the new removal supersedes them.
    // Queued `"set"` writes stay in `kept` so they commit before the removal in creation order.
    const isQueuedRemoval = existing.kind === "remove" && isQueued(existing);
    const isReplaced = isFailed(existing) || isQueuedRemoval;
    if (isReplaced) changes.push(...endPromise(existing.promiseId, "cancelled"));
    else kept.push(existing);
  }

  const added = [...remainingRemovals.values()].map((removal, index) =>
    createRemoveWrite(sync.nextSequenceId + index, path, removal),
  );
  // Replaced writes are omitted from `changed` because the new `"remove"` write in `added` already invalidates the whole row (`colId: null`).
  const changed = [...droppedDrafts, ...added];
  if (changed.length === 0) return unchanged(sync);
  const next = sendNextCommit({
    ...sync,
    writes: [...kept, ...added],
    nextSequenceId: sync.nextSequenceId + added.length,
  });
  return { ...unchanged(next), pendingChanged: pendingChangesOf(sync, changed), changes };
}

/**
 * Appends a new untouched draft to `path`, whatever values it comes with. Its
 * `rowKey` comes from `createDraftKey` and is used by no other row. Edits to the
 * draft update its values directly until `submitDraft` queues it.
 */
export function addDraft(
  sync: DataSync,
  path: LevelPath,
  { rowKey, values, variant }: Pick<DraftRow, "rowKey" | "values" | "variant">,
): SyncTransition {
  const draft: InsertWrite = {
    id: sync.nextSequenceId,
    path,
    kind: "insert",
    operation: { kind: "insert", rowKey, values, ...(variant !== undefined && { variant }) },
    state: { status: "draft", isTouched: false },
    promiseId: null,
  };
  return {
    ...unchanged({ ...sync, writes: [...sync.writes, draft], nextSequenceId: sync.nextSequenceId + 1 }),
    pendingChanged: pendingChangesOf(sync, [draft]),
  };
}

/**
 * Transitions an unsubmitted or failed draft (`rowKey` in `path`) to `"queued"`
 * with optional `promiseId` and starts the next commit if none is in flight.
 * Once queued, the draft is read-only until `commitAnswered` settles it, so no
 * `"set"` write can reference the draft's `rowKey`, which ends when it is saved.
 * Returns unchanged if no matching draft exists or if the draft is already
 * queued or sent (callers must refuse already-saving drafts so `promiseId` does
 * not hang).
 */
export function submitDraft(sync: DataSync, path: LevelPath, rowKey: RowKey, promiseId?: PromiseId): SyncTransition {
  const draft = insertWriteAt(sync, path, rowKey);
  if (!draft || isBeingSaved(draft)) return unchanged(sync);
  return replaceWrite(sync, draft, { ...draft, state: QUEUED, promiseId: promiseId ?? null });
}

/**
 * Handles the cursor leaving draft `rowKey` in `path`: submits the draft if
 * `isTouched` is true, and leaves an untouched or failed draft unchanged.
 */
export function leaveDraft(sync: DataSync, path: LevelPath, rowKey: RowKey): SyncTransition {
  const draft = insertWriteAt(sync, path, rowKey);
  return draft && isDraft(draft) && draft.state.isTouched ? submitDraft(sync, path, rowKey) : unchanged(sync);
}

/** Sets a failed write (`writeId` in `path`) back to `"queued"` at its original position in `writes` and starts the next commit if none is in flight. */
export function retryWrite(sync: DataSync, path: LevelPath, writeId: number): SyncTransition {
  const failed = writeAt(sync, path, writeId);
  return failed && isFailed(failed) ? replaceWrite(sync, failed, withState(failed, QUEUED)) : unchanged(sync);
}

/** Removes a non-sent write (`writeId` in `path`) from `writes` and ends its `promiseId` as `"cancelled"` if present. Returns unchanged if no matching write exists or if the write is currently `"sent"`. */
export function cancelWrite(sync: DataSync, path: LevelPath, writeId: number): SyncTransition {
  const write = writeAt(sync, path, writeId);
  if (!write || isSent(write)) return unchanged(sync);
  return { ...replaceWrite(sync, write, null), changes: endPromise(write.promiseId, "cancelled") };
}

/**
 * Settles the in-flight commit using `results` (one entry per `"sent"` write,
 * in order) and starts the next queued commit afterward.
 *
 * - Saved writes are removed from `writes`, returned in `saved` for
 *   `ListedRows` (with draft inserts also returned in `renamed`),
 *   and appended to `savedMeanwhile` on any in-flight fetch for each save's
 *   level (because that fetch may have read server state before the commit
 *   completed), without marking the level stale.
 * - Failed writes (`"refused"` or `"unclear"`) stay in `writes` at their
 *   original position unless superseded by a newer `"set"` write to the same
 *   cell or a later `"remove"` of the same row (dropping superseded failures
 *   so their older values cannot overwrite newer writes later).
 * - If any result is `"unclear"`, marks the commit's level and every open
 *   ancestor level stale because the write may have saved on the server (the
 *   subsequent fetch refreshes rows without changing the `"unclear"` write).
 */
export function commitAnswered(sync: DataSync, results: readonly CommitResult[]): SyncTransition {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return unchanged(sync);
  // The shell converts length mismatches into failed commit results before calling transition, so this branch is only a defensive guard.
  if (results.length !== sent.length)
    throw new Error(`A commit of ${sent.length} writes was answered with ${results.length} results`);

  const settled = sent.map((each, index) => settleWrite(sync, each, results[index]));
  const isInOpenLevel = ({ path }: Saved | RowRenamed) => isOpen(sync, path);
  const saved = settled.flatMap((each) => each.saved).filter(isInOpenLevel);
  const renamed = settled.flatMap((each) => each.renamed).filter(isInOpenLevel);

  // Keep failed writes at their original index so retries commit in creation order, and remove all other settled `"sent"` writes.
  const writes = sync.writes.flatMap((each) => {
    if (!isSent(each)) return [each];
    const { failed } = settled[sent.indexOf(each)];
    return failed ? [failed] : [];
  });

  // An `"unclear"` write may have saved on the server, so mark its level and every open ancestor level stale.
  const hasUnclear = results.some(({ kind }) => kind === "unclear");
  const pathsToMark = hasUnclear ? levelsReachedFrom(sent[0].path) : [];
  const marked = markStaleEach(withSavedMeanwhile({ ...sync, writes }, saved), pathsToMark);

  return {
    sync: sendNextCommit(marked.sync),
    renamed,
    saved,
    pendingChanged: pendingChangesOf(sync, sent),
    stalePaths: marked.stalePaths,
    changes: settled.flatMap((each) => each.changes),
  };
}

/** Opens `path` as a stale level with nothing fetched (returned in `stalePaths` so the caller fetches it if shown). */
export function open(sync: DataSync, path: LevelPath): SyncTransition {
  return setLevel(sync, path, { load: IDLE_LOAD, isStale: true });
}

/**
 * Removes `path` from `levels` and ends the `promiseIds` of its fetch as `"disposed"`.
 * Existing writes for `path` remain in `writes` to commit normally, while
 * drafts in `path` are no longer reachable in the UI, so touched drafts are
 * queued to commit and untouched drafts are dropped. Runs in `O(writes.length)`.
 */
export function close(sync: DataSync, path: LevelPath): SyncTransition {
  const level = sync.levels.get(path);
  if (!level) return unchanged(sync);

  const isDraftHere = (each: Write): each is DraftWrite => each.path === path && isDraft(each);
  let { writes } = sync;
  // Skip copying `writes` when `path` has no drafts so `hasSameWrites` returns true.
  if (writes.some(isDraftHere)) {
    writes = writes
      .filter((each) => !isDraftHere(each) || each.state.isTouched)
      .map((each) => (isDraftHere(each) ? { ...each, state: QUEUED } : each));
  }

  const closed = { ...sync, writes, levels: sync.levels.delete(path) };
  return { ...unchanged(sendNextCommit(closed)), changes: endWaiters(level, "disposed") };
}

/**
 * Marks `path` stale so it is returned in `stalePaths` immediately
 * if no fetch is in flight, or after the current in-flight fetch finishes.
 * Starting a fetch clears `isStale`, and finishing a fetch preserves it, so an
 * invalidation arriving during a fetch schedules one more fetch afterward.
 */
export function markStale(sync: DataSync, path: LevelPath): SyncTransition {
  const level = sync.levels.get(path);
  if (!level) return unchanged(sync);
  return setLevel(sync, path, level.isStale ? level : { ...level, isStale: true });
}

/**
 * Starts a new fetch for `path` immediately (even while hidden),
 * replacing any fetch already in flight. The new fetch takes over the `promiseIds`
 * of the replaced one and adds `promiseId`. The replaced fetch's effect ticket
 * disappears from `state.effects`, so `transition` ignores any late result
 * from it.
 */
export function refetchImmediate(sync: DataSync, path: LevelPath, promiseId: PromiseId): SyncTransition {
  if (!isOpen(sync, path)) return unchanged(sync);
  const promiseIdsBefore = fetchOut(sync, path)?.promiseIds ?? [];
  return sendFetch(sync, path, [...promiseIdsBefore, promiseId]);
}

/**
 * Starts a fetch for `path` if it is stale and has no fetch in flight. Call
 * this for levels in `SyncTransition.stalePaths` that are shown, and again
 * whenever a hidden level becomes shown (hidden levels keep `isStale` and any
 * in-flight fetch).
 */
export function fetchStale(sync: DataSync, path: LevelPath): SyncTransition {
  const level = sync.levels.get(path);
  return level && hasFetchToSend(level) ? sendFetch(sync, path, []) : unchanged(sync);
}

/**
 * Records that `path`'s in-flight fetch succeeded, setting its load status to
 * `"idle"` and ending all `promiseIds` with `"ready"`. This drops the fetch's
 * `savedMeanwhile`, so read it from `fetchOut` first. Takes no stamp because
 * `transition` drops results for replaced fetches via effect tickets.
 */
export function rowsFetched(sync: DataSync, path: LevelPath): SyncTransition {
  return endFetch(sync, path, IDLE_LOAD, "ready", { kind: "load", path });
}

/**
 * Records that `path`'s in-flight fetch failed with `error`, setting its load
 * status to `"error"` and ending all `promiseIds` with `"error"`. Leaves `isStale`
 * unchanged, so `path` is returned in `stalePaths` only if it was marked stale
 * during the fetch (otherwise no retry is scheduled until the caller refetches
 * or marks it stale).
 */
export function rowsFetchFailed(sync: DataSync, path: LevelPath, error: Error): SyncTransition {
  return endFetch(sync, path, { status: "error", error }, "error", { kind: "load", path, error });
}

/** Clears all open levels and pending writes for grid disposal, ending every tracked write and fetch promise as `"disposed"`. Runs in `O(levels.size + writes.length)`. */
export function dispose(sync: DataSync): SyncTransition {
  const changes: SyncChange[] = sync.writes.flatMap(({ promiseId }) => endPromise(promiseId, "disposed"));
  sync.levels.forEach((level) => changes.push(...endWaiters(level, "disposed")));
  return { ...unchanged({ ...sync, writes: [], levels: PersistentMap.empty() }), changes };
}

// ============================================================================
// Internal
// ============================================================================

type LevelSync = {
  readonly load: LevelLoad;
  /** True when the level needs another fetch. Cleared when a fetch starts and preserved when a fetch ends. */
  readonly isStale: boolean;
};

const IDLE_LOAD: LevelLoad = { status: "idle" };
const QUEUED: Extract<CommitWriteState, { status: "queued" }> = { status: "queued" };
// Each is one object, so that whoever holds a pending cell or row sees by `===` that it stands as before.
const SAVING = { status: "saving" } as const;
const EDITING = { status: "editing" } as const;

type SetWrite = Extract<Write, { kind: "set" }>;
type InsertWrite = Extract<Write, { kind: "insert" }>;
type RemoveWrite = Extract<Write, { kind: "remove" }>;

type WriteWithState<State extends CommitWriteState> =
  | (SetWrite & { readonly state: State })
  | (InsertWrite & { readonly state: State })
  | (RemoveWrite & { readonly state: State });

type DraftWrite = InsertWrite & { readonly state: Extract<WriteState, { status: "draft" }> };
type SentWrite = WriteWithState<Extract<CommitWriteState, { status: "sent" }>>;
type QueuedWrite = WriteWithState<Extract<CommitWriteState, { status: "queued" }>>;

function isSent(write: Write): write is SentWrite {
  return write.state.status === "sent";
}

function isQueued(write: Write): write is QueuedWrite {
  return write.state.status === "queued";
}

function isDraft(write: Write): write is DraftWrite {
  return write.state.status === "draft";
}

function isFailed(write: Write): write is FailedWrite {
  return write.state.status === "refused" || write.state.status === "unclear";
}

/** Returns true if `write` is `"queued"` or currently `"sent"`. */
function isBeingSaved(write: Write): boolean {
  return isQueued(write) || isSent(write);
}

/** Returns what the data source is asked to save. A new row's key means nothing outside the grid, so it is left out. */
function commitOperationOf(operation: WriteOperation): CommitOperation {
  if (operation.kind !== "insert") return operation;
  const { values, variant } = operation;
  return { kind: "insert", values, ...(variant !== undefined && { variant }) };
}

function createSetWrite(id: number, path: LevelPath, { rowKey, colId, value, rowValues }: CellEdit): SetWrite {
  return {
    id,
    path,
    kind: "set",
    operation: { kind: "set", rowKey, colId, value, valuesBefore: rowValues },
    state: QUEUED,
    promiseId: null,
  };
}

function createRemoveWrite(id: number, path: LevelPath, { rowKey, rowValues, promiseId }: RowRemoval): RemoveWrite {
  return {
    id,
    path,
    kind: "remove",
    operation: { kind: "remove", rowKey },
    state: QUEUED,
    removedRowValues: rowValues,
    promiseId: promiseId ?? null,
  };
}

/** Returns a copy of `write` with `state`, preserving its narrowed `Write` variant. */
function withState<State extends CommitWriteState>(write: Write, state: State): WriteWithState<State> {
  return { ...write, state };
}

/** Converts a `CommitWriteState` into the UI-facing `CellWriteState` (`"saving"`, `"refused"`, or `"unclear"`). */
function pendingWriteStateOf(state: CommitWriteState): CellWriteState {
  return state.status === "refused" || state.status === "unclear" ? state : SAVING;
}

function createDraftRow({ id, operation: { rowKey, values, variant }, state }: InsertWrite): DraftRow {
  return {
    rowKey,
    writeId: id,
    values,
    state: state.status === "draft" ? EDITING : pendingWriteStateOf(state),
    ...(variant !== undefined && { variant }),
  };
}

/** Returns an updated copy of draft `write` with `edits` merged into `write.operation.values` and `isTouched` set to true (if still in `"draft"` status). */
function withCells(write: InsertWrite, edits: ReadonlyMap<ColId, CellEdit>): InsertWrite {
  const values = { ...write.operation.values };
  for (const { colId, value } of edits.values()) values[colId] = value;
  const state: WriteState = write.state.status === "draft" ? { ...write.state, isTouched: true } : write.state;
  return { ...write, operation: { ...write.operation, values }, state };
}

/** Finds the `"insert"` write in `path` matching `rowKey`, or returns `undefined`. */
function insertWriteAt(sync: DataSync, path: LevelPath, rowKey: RowKey): InsertWrite | undefined {
  return sync.writes.find(
    (each): each is InsertWrite => each.kind === "insert" && each.path === path && each.operation.rowKey === rowKey,
  );
}

/** Replaces `before` with `next` in `sync.writes` (or deletes `before` when `next` is `null`) and calls `sendNextCommit`. */
function replaceWrite(sync: DataSync, before: Write, next: Write | null): SyncTransition {
  const writes = next
    ? sync.writes.map((each) => (each === before ? next : each))
    : sync.writes.filter((each) => each !== before);
  return { ...unchanged(sendNextCommit({ ...sync, writes })), pendingChanged: pendingChangesOf(sync, [before]) };
}

/** If no commit is in flight, marks the oldest `"queued"` write (and any other writes matching `isInCommitOf`) as `"sent"` with a new stamp. */
function sendNextCommit(sync: DataSync): DataSync {
  const oldest = sync.writes.find(isQueued);
  if (!oldest || sync.writes.some(isSent)) return sync;

  const state: Extract<CommitWriteState, { status: "sent" }> = { status: "sent", stamp: sync.nextSequenceId };
  const writes = sync.writes.map((each) => (isInCommitOf(oldest, each) ? withState(each, state) : each));
  return { ...sync, writes, nextSequenceId: sync.nextSequenceId + 1 };
}

/** Returns true when `write` is included in the same commit batch as `oldest` (either `write === oldest`, or both are queued `"set"` writes on the same row). */
function isInCommitOf(oldest: Write, write: Write): boolean {
  if (write === oldest) return true;
  // An `"insert"` or `"remove"` is always committed alone.
  if (oldest.kind !== "set" || write.kind !== "set") return false;
  const isSameRow = write.path === oldest.path && write.operation.rowKey === oldest.operation.rowKey;
  return isSameRow && isQueued(write);
}

/** Outcome of settling a single `"sent"` write against its `CommitResult`. */
type SettledWrite = {
  /** Updated `FailedWrite` to keep in `sync.writes`, or `null` if the write saved or was superseded by a newer write. */
  readonly failed: FailedWrite | null;
  readonly saved: readonly Saved[];
  readonly renamed: readonly RowRenamed[];
  readonly changes: readonly SyncChange[];
};

function settleWrite(sync: DataSync, write: Write, result: CommitResult): SettledWrite {
  const { id: writeId, path, operation, promiseId } = write;

  if (result.kind === "saved") {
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

  const failure: WriteFailure = { status: result.kind, reason: result.reason };
  const ended = endPromise(promiseId, failure.status);
  // Drop the failed write without emitting `writeFailed` because a newer write in `sync.writes` already supersedes it.
  if (hasNewerWrite(sync, write)) return { failed: null, saved: [], renamed: [], changes: ended };

  const event: SyncChange = { kind: "event", event: { kind: "writeFailed", path, writeId, operation, failure } };
  // Clear `promiseId` because the promise resolves on this first failure, so a later retry will not emit a duplicate `promiseEnded` change.
  const failed: FailedWrite = { ...withState(write, failure), promiseId: null };
  return { failed, saved: [], renamed: [], changes: [event, ...ended] };
}

/** Returns true if a later entry in `sync.writes` overwrites the same cell or removes the same row as `write`. */
function hasNewerWrite(sync: DataSync, write: Write): boolean {
  // Drafts are read-only while committing, so no newer write can supersede an `"insert"`.
  if (write.kind === "insert") return false;
  const index = sync.writes.findIndex((each) => each.id === write.id);
  return sync.writes.slice(index + 1).some((later) => {
    if (later.path !== write.path || later.operation.rowKey !== write.operation.rowKey) return false;
    if (later.kind === "remove") return true;
    return later.kind === "set" && write.kind === "set" && later.operation.colId === write.operation.colId;
  });
}

/** Extracts additional `Saved` updates returned by the data source for the parent master row (`masterValues`) or level chrome rows (`chromeRows`). */
function otherSavesOf(path: LevelPath, { masterValues, chromeRows }: WriteAnswer): readonly Saved[] {
  const saved: Saved[] = [];
  const above = LevelPath.parent(path);
  if (masterValues && above)
    saved.push({ kind: "values", path: above.parentPath, rowKey: above.parentRowKey, values: masterValues });
  if (chromeRows) saved.push({ kind: "chromeRows", path, chromeRows });
  return saved;
}

/** Builds the `Saved` record for `operation`, merging server-returned `answer.values` over the submitted value for `"set"` writes. */
function saveOfOperation(path: LevelPath, operation: WriteOperation, answer: WriteAnswer): Saved {
  switch (operation.kind) {
    case "set":
      return {
        kind: "values",
        path,
        rowKey: operation.rowKey,
        values: { [operation.colId]: operation.value, ...answer.values },
      };
    case "insert":
      // The shell validates that saved insert results include `node` before calling transition, so this branch is only a defensive guard.
      if (!answer.node) throw new Error("A new row is saved, and the answer does not have it");
      return { kind: "insert", path, node: answer.node };
    case "remove":
      return { kind: "remove", path, rowKey: operation.rowKey };
  }
}

/** Returns the `RowRenamed` entry of a saved `"insert"` write, whose row has a key from the data source in place of the grid's. */
function renameOf(path: LevelPath, operation: WriteOperation, saved: Saved): readonly RowRenamed[] {
  if (operation.kind !== "insert" || saved.kind !== "insert") return [];
  return [
    {
      path,
      rowIdBefore: RowId.createForEntity(path, operation.rowKey),
      rowIdAfter: RowId.createForEntity(path, saved.node.rowKey),
    },
  ];
}

/** Returns `path` and every ancestor level above it, whether open or closed (used to mark levels stale after an `"unclear"` commit). */
function levelsReachedFrom(path: LevelPath): readonly LevelPath[] {
  const above = LevelPath.parent(path);
  return above ? [path, ...levelsReachedFrom(above.parentPath)] : [path];
}

/** Applies `markStale` to every level in `paths` (closed levels are ignored) and collects the resulting `stalePaths`. */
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

/** Appends each confirmed save to `savedMeanwhile` on any in-flight fetch for that save's level. */
function withSavedMeanwhile(sync: DataSync, saved: readonly Saved[]): DataSync {
  let { levels } = sync;
  for (const each of saved) {
    const level = levels.get(each.path);
    if (level?.load.status !== "fetching") continue;
    const { out } = level.load;
    const savedMeanwhile = [...out.savedMeanwhile, each];
    levels = levels.set(each.path, { ...level, load: { status: "fetching", out: { ...out, savedMeanwhile } } });
  }
  return levels === sync.levels ? sync : { ...sync, levels };
}

/** Converts `writes` in open levels into `PendingChange` entries identifying the cells or rows whose pending overlay changed. */
function pendingChangesOf(sync: DataSync, writes: readonly Write[]): readonly PendingChange[] {
  return writes
    .filter(({ path }) => isOpen(sync, path))
    .map((each) => ({
      path: each.path,
      rowKey: each.operation.rowKey,
      colId: each.kind === "set" ? each.operation.colId : null,
    }));
}

/** Returns the inner `Map` for `rowKey` in `byRow`, creating and inserting an empty one if missing. */
function getOrCreateEntry<Value>(byRow: Map<RowKey, Map<ColId, Value>>, rowKey: RowKey): Map<ColId, Value> {
  let entry = byRow.get(rowKey);
  if (!entry) byRow.set(rowKey, (entry = new Map()));
  return entry;
}

function isOpen(sync: DataSync, path: LevelPath): boolean {
  return sync.levels.has(path);
}

function unchanged(sync: DataSync): SyncTransition {
  return { sync, renamed: [], saved: [], pendingChanged: [], stalePaths: [], changes: [] };
}

/** Returns true when the level is marked stale and has no fetch currently in flight. */
function hasFetchToSend({ isStale, load }: LevelSync): boolean {
  return isStale && load.status !== "fetching";
}

/** Stores `level` at `path` and includes `path` in `stalePaths` if `hasFetchToSend(level)` is true. */
function setLevel(
  sync: DataSync,
  path: LevelPath,
  level: LevelSync,
  changes: readonly SyncChange[] = [],
): SyncTransition {
  const levels = sync.levels.set(path, level);
  const next = levels === sync.levels ? sync : { ...sync, levels };
  return { ...unchanged(next), stalePaths: hasFetchToSend(level) ? [path] : [], changes };
}

/** Starts a new fetch with a fresh stamp for `path` (replacing any in-flight fetch), and clears `isStale`. */
function sendFetch(sync: DataSync, path: LevelPath, promiseIds: readonly PromiseId[]): SyncTransition {
  const stamp: Stamp = sync.nextSequenceId;
  const out: FetchOut = { stamp, savedMeanwhile: [], promiseIds };
  return setLevel({ ...sync, nextSequenceId: stamp + 1 }, path, { load: { status: "fetching", out }, isStale: false }, [
    { kind: "load", path },
  ]);
}

/** Finishes `path`'s in-flight fetch by setting `load`, ending its `promiseIds` with `outcome`, and preserving `isStale` so any concurrent invalidation schedules another fetch. */
function endFetch(
  sync: DataSync,
  path: LevelPath,
  load: LevelLoad,
  outcome: FetchOutcome,
  change: SyncChange,
): SyncTransition {
  const level = sync.levels.get(path);
  if (!level) return unchanged(sync);
  return setLevel(sync, path, { ...level, load }, [change, ...endWaiters(level, outcome)]);
}

function endWaiters({ load }: LevelSync, outcome: FetchOutcome): readonly SyncChange[] {
  if (load.status !== "fetching") return [];
  return load.out.promiseIds.map((promiseId): SyncChange => ({ kind: "promiseEnded", promiseId, outcome }));
}

/** Returns a `"promiseEnded"` `SyncChange` for `promiseId` and `outcome`, or an empty array if `promiseId` is absent. */
function endPromise(promiseId: PromiseId | null | undefined, outcome: WriteOutcome): readonly SyncChange[] {
  return promiseId == null ? [] : [{ kind: "promiseEnded", promiseId, outcome }];
}
