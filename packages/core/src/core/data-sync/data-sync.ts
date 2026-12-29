// Sync state machine for a grid: tracks unsaved writes and the fetch and
// staleness state of each open level. This module performs no I/O and stores no
// loaded rows.
//
// `DataSync` stores two collections:
// - `writes`: every unsaved cell edit, draft row, and row removal across the
//   grid, in creation order. Writes stay in `writes` even after their level
//   closes, so closing a level (for example when its master row is removed or
//   filtered out) does not lose user input.
// - `levels`: the fetch status and stale mark of each open level, from `open`
//   until `close`. Data tied to a single in-flight fetch is stored in its
//   `FetchOut` and discarded when that fetch ends.
//
// Callers read `DataSync` to derive active effects and row overlays, then call
// update functions when those requests finish:
// - `fetchOut(sync, path)` -> settled by `rowsFetched` or `rowsFetchFailed`
// - `commitOut(sync)` -> settled by `commitAnswered`
// - `pendingAt(sync, path)` -> unsaved writes overlaid on a level's loaded rows
//
// Example lifecycle when a level opens and the user edits a cell:
//
//   let sync = DataSync.open(DataSync.create(), orders).sync; // stale, nothing sent yet
//   sync = DataSync.fetchStale(sync, orders).sync;            // `fetchOut(sync, orders)` is now set
//   sync = DataSync.rowsFetched(sync, orders).sync;           // `fetchOut(sync, orders)` is now undefined
//
//   sync = DataSync.writeCells(sync, orders, [edit]).sync;    // `commitOut(sync)` is now set
//   sync = DataSync.commitAnswered(sync, results).sync;       // `commitOut(sync)` is now null
//
// Every update returns a `SyncTransition` with the next `DataSync` and the
// follow-up work for the rest of the grid (`GridDraft.updateSync` applies all
// fields in one place). `DataSync` does not track which levels are mounted
// (`isLevelMounted` in `core/movement` answers that), so updates list stale
// levels in `stalePaths` and the caller calls `fetchStale` for the ones that are
// mounted.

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

/**
 * An unsaved write identified by `path` and `id`. The union is discriminated by
 * `kind` so `"draft"` status exists only on `"insert"` writes and
 * `removedRowValues` exists only on `"remove"` writes. A write stays in
 * `DataSync.writes` even after `path` closes.
 */
export type Write =
  | {
      readonly id: number;
      readonly path: LevelPath;
      readonly kind: "set";
      readonly operation: Extract<WriteOperation, { kind: "set" }>;
      readonly state: CommitWriteState;
      /** Always `null` because cell edits do not return a caller-awaited promise. */
      readonly promiseId: null;
    }
  | {
      readonly id: number;
      readonly path: LevelPath;
      readonly kind: "insert";
      readonly operation: Extract<WriteOperation, { kind: "insert" }>;
      readonly state: WriteState;
      /**
       * Optional `PromiseId` resolved on the write's first commit result or
       * when dropped unsent (`"cancelled"` or `"disposed"`). Cleared on failure
       * so a later retry does not resolve the promise twice.
       */
      readonly promiseId: PromiseId | null;
    }
  | {
      readonly id: number;
      readonly path: LevelPath;
      readonly kind: "remove";
      readonly operation: Extract<WriteOperation, { kind: "remove" }>;
      readonly state: CommitWriteState;
      /**
       * Row values captured when the removal was queued. Stored here because
       * `operation` omits row values and the row may unload before the write settles.
       */
      readonly removedRowValues: Readonly<Record<ColId, unknown>>;
      /**
       * Optional `PromiseId` resolved on the write's first commit result or
       * when dropped unsent (`"cancelled"` or `"disposed"`). Cleared on failure
       * so a later retry does not resolve the promise twice.
       */
      readonly promiseId: PromiseId | null;
    };

/** Lifecycle status of an `"insert"` write, including unsubmitted `"draft"` status. */
export type WriteState =
  /**
   * Unsubmitted new row. `isTouched` starts `false` in `addDraft` and becomes
   * `true` once `writeCells` edits any cell on the draft, so `leaveDraft`
   * submits it, `close` queues it instead of dropping it, and
   * `hasUnfinishedWrites` returns `true`.
   */
  { readonly status: "draft"; readonly isTouched: boolean } | CommitWriteState;

/**
 * A write whose commit failed (`"refused"` or `"unclear"`). It stays in
 * `DataSync.writes` until the user retries, cancels, or overwrites it, while
 * other queued writes continue committing.
 */
export type FailedWrite = WriteWithState<WriteFailure>;

/** Input for writing a single cell. `rowValues` is the row's values at write time and is passed to the commit operation as `valuesBefore`. */
export type CellEdit = {
  readonly rowKey: RowKey;
  readonly colId: ColId;
  readonly value: unknown;
  readonly rowValues: Readonly<Record<ColId, unknown>>;
};

/** Input for removing a row. `rowValues` is the row's values at removal time, and `promiseId` (when set) resolves when the removal settles or is cancelled. */
export type RowRemoval = {
  readonly rowKey: RowKey;
  readonly rowValues: Readonly<Record<ColId, unknown>>;
  readonly promiseId?: PromiseId;
};

/** In-flight fetch for all rows of a level. */
export type FetchOut = {
  readonly stamp: Stamp;
  /**
   * Edits to this level that the server saved since the fetch started, oldest
   * first. The user made them in this grid, or the host application made them
   * through the runtime. The caller puts them in the fetched rows, because the
   * server may have read those rows before it saved the edits.
   */
  readonly userEditsSavedDuringFetch: readonly Saved[];
  /**
   * Promises waiting on this fetch, oldest first. A replacement fetch started
   * by `refetchImmediate` carries these over and appends its own `promiseId`.
   */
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

/** Identifies a cell whose pending overlay changed, or a whole row (`colId: null`) when a draft or removal changed. */
export type PendingChange = { readonly path: LevelPath; readonly rowKey: RowKey; readonly colId: ColId | null };

/** Recorded when a draft insert saves, because the data source assigns the saved row's `rowKey` and changes its `RowId` from `rowIdBefore` to `rowIdAfter`. */
export type RowRenamed = { readonly path: LevelPath; readonly rowIdBefore: RowId; readonly rowIdAfter: RowId };

/** External change emitted by a `DataSync` update for topic invalidation and host notices. */
export type SyncChange =
  /** A fetch for `path` started, finished or was cancelled (`error` is set when the fetch failed). */
  | { readonly kind: "load"; readonly path: LevelPath; readonly error?: Error }
  /** A tracked fetch or write promise finished with `outcome`. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome | WriteOutcome }
  /** A commit result settled a write (`path` inside `event` may already be closed). */
  | { readonly kind: "event"; readonly event: WriteEvent };

/**
 * Result of a `DataSync` update. `sync` keeps its previous reference when
 * nothing changed. Every field except `changes` covers only levels that are
 * currently open, and callers apply `saved`, `renamed`, `pendingChanged`, and
 * `stalePaths` in that order.
 */
export type SyncTransition = {
  readonly sync: DataSync;
  /** Confirmed saves from the data source to apply to `ListedRows` before refreshing pending writes. */
  readonly saved: readonly Saved[];
  /**
   * Saved drafts whose rows received a new `RowId`. After applying `saved` and
   * before refreshing `pendingChanged`, the level lists the row under both IDs
   * unless the data source omitted the saved row.
   */
  readonly renamed: readonly RowRenamed[];
  /** Open-level cells and rows whose pending overlay changed in `sync`. */
  readonly pendingChanged: readonly PendingChange[];
  /**
   * Stale open levels with no fetch in flight. `DataSync` does not track which
   * levels are mounted, so the caller calls `fetchStale` for levels that are
   * (`isLevelMounted`). The others stay marked stale until they are mounted.
   */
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
 * Returns the in-flight commit, or `null` if none is running. At most one
 * commit runs at a time across the grid. It has the oldest `"queued"` write and
 * every other queued write of the same `kind` and `path`. Runs in
 * `O(writes.length)`.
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

/** Finds the pending write with `writeId` for `path` (even if `path` is closed), or returns `undefined` if none matches. Runs in `O(writes.length)`. */
export function writeAt(sync: DataSync, path: LevelPath, writeId: number): Write | undefined {
  return sync.writes.find((each) => each.id === writeId && each.path === path);
}

/**
 * Builds the `PendingWrites` overlay (pending cell values, pending removals,
 * and drafts) for `path`. Later `"set"` writes overwrite earlier ones for the
 * same cell because `writes` is stored in creation order. Computed on demand
 * in `O(writes.length)`.
 */
export function pendingAt(sync: DataSync, path: LevelPath): PendingWrites {
  const cells = new Map<RowKey, Map<ColId, PendingCell>>();
  const removes = new Map<RowKey, PendingRow>();
  const drafts: DraftRow[] = [];
  for (const each of sync.writes) {
    if (each.path !== path) continue;
    switch (each.kind) {
      case "set":
        // Later entries overwrite earlier ones for the same cell because `sync.writes` is in creation order.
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

/** Returns `true` if any write would be lost on disposal (all non-draft writes plus drafts with `isTouched: true`). Runs in `O(writes.length)`. */
export function hasUnfinishedWrites(sync: DataSync): boolean {
  return sync.writes.some(({ state }) => state.status !== "draft" || state.isTouched);
}

/** Returns `true` when `before` and `after` share the same `writes` array reference (no write was added, removed, or changed). */
export function hasSameWrites(before: DataSync, after: DataSync): boolean {
  return before.writes === after.writes;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Queues cell writes (`edits`) for `path` and starts the next commit if none is
 * in flight. If `edits` contains multiple entries for the same `(rowKey, colId)`,
 * the last one wins. Each edit replaces any unsent (`"queued"` or failed) `"set"`
 * write for the same cell and queues behind an in-flight `"sent"` write, so a
 * cell has at most one queued or failed write. Edits targeting an unsubmitted
 * or failed draft update the draft's `values` in place (marking `"draft"`
 * status `isTouched: true` and keeping any failure status so a later retry
 * sends the updated values), while drafts currently `"queued"` or `"sent"` are
 * read-only and ignored here (callers validate that beforehand). Runs in
 * `O(edits.length + writes.length)`.
 */
export function writeCells(sync: DataSync, path: LevelPath, edits: readonly CellEdit[]): SyncTransition {
  // Edits that still need new `"set"` writes, because edits targeting an existing draft are removed below.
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

    // Draft rows store cell values on their `"insert"` write, so edits update the draft in place instead of adding `"set"` writes.
    if (existing.kind === "insert") {
      remainingEdits.delete(rowKey);
      if (isBeingSaved(existing)) {
        kept.push(existing);
      } else {
        const editedDraft = putCellEditsInDraft(existing, editsOfRow);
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
  // Omit replaced writes from `changed` because the replacement write in `added` already covers the same `(path, rowKey, colId)`.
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
 * Queues row `removals` for `path` and starts the next commit if none is in
 * flight. Removing an unsubmitted or failed draft drops the draft locally and
 * ends the removal's `promiseId` as `"cancelled"` because nothing is committed,
 * while a draft currently `"queued"` or `"sent"` is read-only and left
 * unchanged. For non-draft rows, any failed write or queued `"remove"` on the
 * same row is dropped (ending its `promiseId` as `"cancelled"`), while queued
 * `"set"` writes are kept, because the row and its edits stay if the removal is
 * refused. They normally commit first (`isInCommitOf` has the exception).
 * Callers must list each `rowKey` at most once and omit drafts being saved so
 * every supplied `promiseId` resolves. Runs in
 * `O(removals.length + writes.length)`.
 */
export function removeRows(sync: DataSync, path: LevelPath, removals: readonly RowRemoval[]): SyncTransition {
  // Removals that still need new `"remove"` writes, because removals targeting a draft are removed below.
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

    // Drop any failed write or queued `"remove"` for this row because the new removal supersedes it.
    // Keep queued `"set"` writes, because the user would lose those edits if the removal were refused.
    const isQueuedRemoval = existing.kind === "remove" && isQueued(existing);
    const isReplaced = isFailed(existing) || isQueuedRemoval;
    if (isReplaced) changes.push(...endPromise(existing.promiseId, "cancelled"));
    else kept.push(existing);
  }

  const added = [...remainingRemovals.values()].map((removal, index) =>
    createRemoveWrite(sync.nextSequenceId + index, path, removal),
  );
  // Omit replaced writes from `changed` because the new `"remove"` write in `added` already invalidates the whole row (`colId: null`).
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
 * Appends a new untouched draft to `path`. The caller supplies a unique
 * `rowKey` from `createDraftKey`. Subsequent edits via `writeCells` update the
 * draft's `values` directly until `submitDraft` queues it.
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
 * Once queued, the draft is read-only until `commitAnswered` settles it so no
 * `"set"` write can reference a draft `rowKey` that will be replaced when saved.
 * Returns unchanged if no matching draft exists or if the draft is already
 * `"queued"` or `"sent"` (callers must refuse already-saving drafts beforehand
 * so `promiseId` does not stay unresolved).
 */
export function submitDraft(sync: DataSync, path: LevelPath, rowKey: RowKey, promiseId?: PromiseId): SyncTransition {
  const draft = insertWriteAt(sync, path, rowKey);
  if (!draft || isBeingSaved(draft)) return unchanged(sync);
  return replaceWrite(sync, draft, { ...draft, state: QUEUED, promiseId: promiseId ?? null });
}

/**
 * Submits draft `rowKey` in `path` when it is still in `"draft"` status with
 * `isTouched: true`, and returns unchanged for untouched, queued, sent, failed,
 * or non-draft rows. Call this when the cursor leaves a row.
 */
export function leaveDraft(sync: DataSync, path: LevelPath, rowKey: RowKey): SyncTransition {
  const draft = insertWriteAt(sync, path, rowKey);
  return draft && isDraft(draft) && draft.state.isTouched ? submitDraft(sync, path, rowKey) : unchanged(sync);
}

/** Sets a failed write (`writeId` in `path`) back to `"queued"` at its original position in `writes` and starts the next commit if none is in flight. Returns unchanged if the write is missing or not failed. */
export function retryWrite(sync: DataSync, path: LevelPath, writeId: number): SyncTransition {
  const failed = writeAt(sync, path, writeId);
  return failed && isFailed(failed) ? replaceWrite(sync, failed, setWriteState(failed, QUEUED)) : unchanged(sync);
}

/** Removes a non-`"sent"` write (`writeId` in `path`) from `writes` and ends its `promiseId` as `"cancelled"` if present. Returns unchanged if no matching write exists or if the write is currently `"sent"`. */
export function cancelWrite(sync: DataSync, path: LevelPath, writeId: number): SyncTransition {
  const write = writeAt(sync, path, writeId);
  if (!write || isSent(write)) return unchanged(sync);
  return { ...replaceWrite(sync, write, null), changes: endPromise(write.promiseId, "cancelled") };
}

/**
 * Records the data source's answer (`results`) to the in-flight commit batch
 * and starts the next queued commit.
 *
 * At most one commit batch is in flight at a time, targeting a single level,
 * and `results` must contain one `CommitResult` per `"sent"` write in the same
 * order `commitOut` exposed them. Returns unchanged if no commit is in flight,
 * and throws if `results.length` does not match the number of `"sent"` writes
 * or if a saved `"insert"` omits `node` (the shell validates both before
 * calling `transition`).
 *
 * `DataSync` does not store loaded rows or cursor state, so the returned
 * `SyncTransition` lists the follow-up updates for `GridDraft.updateSync`:
 * - `"saved"` writes are removed from `writes` without marking any level stale.
 *   Their confirmed saves (plus any `masterValues` for the parent row) are
 *   returned in `saved` for open levels and appended to
 *   `userEditsSavedDuringFetch` on the in-flight fetch of each save's level,
 *   because that fetch may have read server state before the commit landed.
 *   Saved `"insert"` writes in open levels also appear in `renamed` so the
 *   cursor can move from the draft ID to the data source's assigned ID.
 * - `"refused"` and `"unclear"` writes emit `"promiseEnded"` for their
 *   `promiseId` (if any) and stay at their original position in `writes` with
 *   `promiseId: null` (so retries preserve creation order and do not end the
 *   promise twice), unless a newer write in `writes` already overwrites the
 *   same cell or removes the same row. Superseded failures are dropped without
 *   a `writeFailed` event so their older values cannot overwrite newer work on
 *   retry.
 * - If any result is `"unclear"` (even one dropped as superseded), the commit's
 *   level and every open ancestor level are marked stale because the write may
 *   have saved on the server and changed rows or ancestor totals. The
 *   subsequent fetch refreshes rows without clearing the `"unclear"` write.
 */
export function commitAnswered(sync: DataSync, results: readonly CommitResult[]): SyncTransition {
  const sent = sync.writes.filter(isSent);
  if (sent.length === 0) return unchanged(sync);
  // The shell converts length mismatches into `"unclear"` results before calling `transition`, so this check is a defensive guard.
  if (results.length !== sent.length)
    throw new Error(`A commit of ${sent.length} writes was answered with ${results.length} results`);

  // Every write in an in-flight commit belongs to the same level (`sendNextCommit` never batches across levels).
  const commitPath = sent[0].path;
  const settled = settleCommitWrites(sync.writes, sent, results);

  // `rowsByLevel` and in-flight fetches exist only for open levels, while host notices in `settled.changes` still fire for closed levels.
  // A saved write on a closed detail level can include `masterValues` for an open parent level, so filter each entry by its own path.
  const savedInOpenLevels = settled.saved.filter(({ path }) => isOpen(sync, path));
  const renamedInOpenLevels = settled.renamed.filter(({ path }) => isOpen(sync, path));

  let next: DataSync = { ...sync, writes: replaceSettledWrites(sync.writes, settled.failedByWrite) };
  next = addUserEditsToFetchesOut(next, savedInOpenLevels);

  // Check `results` rather than `settled.failedByWrite` so a superseded `"unclear"` write still marks its level and open ancestors stale.
  let stalePaths: readonly LevelPath[] = [];
  if (results.some(({ kind }) => kind === "unclear")) {
    const marked = markLevelAndAncestorsStale(next, commitPath);
    next = marked.sync;
    stalePaths = marked.stalePaths;
  }

  // Runs after `replaceSettledWrites` clears `"sent"` writes. Promoting queued writes to `"sent"` does not change their `"saving"` pending overlay, so `pendingChanged` covers only `sent`.
  next = sendNextCommit(next);

  return {
    sync: next,
    saved: savedInOpenLevels,
    renamed: renamedInOpenLevels,
    pendingChanged: pendingChangesOf(sync, sent),
    stalePaths,
    changes: settled.changes,
  };
}

/**
 * Opens `path` as idle and stale, returning `path` in `stalePaths` so the
 * caller fetches it if mounted. Callers must only open a path that is not already
 * open, because calling `open` on an open path overwrites its fetch state
 * without ending waiting promises.
 */
export function open(sync: DataSync, path: LevelPath): SyncTransition {
  return setLevel(sync, path, { load: IDLE_LOAD, isStale: true });
}

/**
 * Removes `path` from `levels` and ends any in-flight fetch's `promiseIds` as
 * `"disposed"`. Non-draft writes for `path` stay in `writes` to commit
 * normally, while drafts in `path` are no longer reachable in the UI, so
 * touched drafts are queued to commit and untouched drafts are dropped. Starts
 * the next commit if none is in flight. Returns unchanged if `path` is not
 * open. Runs in `O(writes.length)`.
 */
export function close(sync: DataSync, path: LevelPath): SyncTransition {
  const level = sync.levels.get(path);
  if (!level) return unchanged(sync);

  const isDraftHere = (each: Write): each is DraftWrite => each.path === path && isDraft(each);
  let { writes } = sync;
  // Skip copying `writes` when `path` has no drafts so `hasSameWrites` stays `true`.
  if (writes.some(isDraftHere)) {
    writes = writes
      .filter((each) => !isDraftHere(each) || each.state.isTouched)
      .map((each) => (isDraftHere(each) ? { ...each, state: QUEUED } : each));
  }

  const closed = { ...sync, writes, levels: sync.levels.delete(path) };
  return { ...unchanged(sendNextCommit(closed)), changes: endWaiters(level, "disposed") };
}

/**
 * Marks an open level `path` stale so it is returned in `stalePaths`
 * immediately when no fetch is in flight, or after the current in-flight fetch
 * finishes. Starting a fetch clears `isStale` and finishing a fetch preserves
 * it, so an invalidation arriving during a fetch schedules one more fetch
 * afterward. Returns unchanged if `path` is not open.
 */
export function markStale(sync: DataSync, path: LevelPath): SyncTransition {
  const level = sync.levels.get(path);
  if (!level) return unchanged(sync);
  return setLevel(sync, path, level.isStale ? level : { ...level, isStale: true });
}

/**
 * Starts a fresh fetch for an open level `path` immediately (even while
 * hidden), replacing any fetch already in flight and clearing `isStale`. The
 * new fetch keeps the replaced fetch's `promiseIds` and appends `promiseId`.
 * Because the replaced fetch's effect ticket disappears from `state.effects`,
 * `transition` ignores any late result from it. Returns unchanged if `path` is
 * not open.
 */
export function refetchImmediate(sync: DataSync, path: LevelPath, promiseId: PromiseId): SyncTransition {
  if (!isOpen(sync, path)) return unchanged(sync);
  const promiseIdsBefore = fetchOut(sync, path)?.promiseIds ?? [];
  return sendFetch(sync, path, [...promiseIdsBefore, promiseId]);
}

/**
 * Starts a fetch for `path` if it is open, marked stale, and has no fetch in
 * flight, clearing `isStale`. Call this for levels in `SyncTransition.stalePaths`
 * that are mounted, and again whenever a level becomes mounted (the others keep
 * `isStale`).
 */
export function fetchStale(sync: DataSync, path: LevelPath): SyncTransition {
  const level = sync.levels.get(path);
  return level && hasFetchToSend(level) ? sendFetch(sync, path, []) : unchanged(sync);
}

/**
 * Gives up the in-flight fetch of `path`, because the user scrolled past its
 * master row, and marks the level stale so that it is fetched again when it is
 * mounted again. Loaded rows are not touched. Returns unchanged if no fetch is
 * in flight, or if a promise waits for it, which only the answer may end.
 *
 * The fetch's `userEditsSavedDuringFetch` go with it: the rows have those edits,
 * and the next fetch starts after they were saved.
 */
export function cancelFetch(sync: DataSync, path: LevelPath): SyncTransition {
  const out = fetchOut(sync, path);
  if (!out || out.promiseIds.length > 0) return unchanged(sync);
  return setLevel(sync, path, { load: IDLE_LOAD, isStale: true }, [{ kind: "load", path }]);
}

/**
 * Records that `path`'s in-flight fetch succeeded, setting its load status to
 * `"idle"`, emitting a `"load"` change, and ending all fetch `promiseIds` with
 * `"ready"`. Preserves `isStale` so a concurrent invalidation appears in
 * `stalePaths`. Drops the fetch's `userEditsSavedDuringFetch`, so callers read
 * it from `fetchOut` beforehand. Takes no stamp because `transition` drops
 * results for replaced fetches via effect tickets. Returns unchanged if `path`
 * is not open.
 */
export function rowsFetched(sync: DataSync, path: LevelPath): SyncTransition {
  return endFetch(sync, path, IDLE_LOAD, "ready", { kind: "load", path });
}

/**
 * Records that `path`'s in-flight fetch failed with `error`, setting its load
 * status to `"error"`, emitting a `"load"` change with `error`, and ending all
 * fetch `promiseIds` with `"error"`. Preserves `isStale`, so `path` is returned
 * in `stalePaths` only if it was marked stale during the fetch (otherwise no
 * retry runs until the caller refetches or marks it stale). Returns unchanged
 * if `path` is not open.
 */
export function rowsFetchFailed(sync: DataSync, path: LevelPath, error: Error): SyncTransition {
  return endFetch(sync, path, { status: "error", error }, "error", { kind: "load", path, error });
}

/** Clears all open levels and pending writes for grid disposal, ending every tracked write and fetch `promiseId` as `"disposed"`. Runs in `O(levels.size + writes.length)`. */
export function dispose(sync: DataSync): SyncTransition {
  const changes: SyncChange[] = sync.writes.flatMap(({ promiseId }) => endPromise(promiseId, "disposed"));
  sync.levels.forEach((level) => changes.push(...endWaiters(level, "disposed")));
  return { ...unchanged({ ...sync, writes: [], levels: PersistentMap.empty() }), changes };
}

// ============================================================================
// Internal
// ============================================================================

/** Status of a write that is queued, in flight, or failed (never an unsubmitted draft). */
type CommitWriteState =
  /** Waiting in `DataSync.writes` until no other commit is in flight. */
  | { readonly status: "queued" }
  /** Included in the currently in-flight commit identified by `stamp`. */
  | { readonly status: "sent"; readonly stamp: Stamp }
  | WriteFailure;

type LevelSync = {
  readonly load: LevelLoad;
  /** True when the level needs another fetch. Cleared when a fetch starts and preserved when a fetch ends. */
  readonly isStale: boolean;
};

const IDLE_LOAD: LevelLoad = { status: "idle" };
const QUEUED: Extract<CommitWriteState, { status: "queued" }> = { status: "queued" };
// Shared constants so callers comparing pending cell or row state by `===` see no change when status stays the same.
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

/** Converts a stored `WriteOperation` into the `CommitOperation` sent to the data source, omitting the grid-internal draft `rowKey` on inserts. */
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
function setWriteState<State extends CommitWriteState>(write: Write, state: State): WriteWithState<State> {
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
function putCellEditsInDraft(write: InsertWrite, edits: ReadonlyMap<ColId, CellEdit>): InsertWrite {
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
  const writes = sync.writes.map((each) => (isInCommitOf(oldest, each) ? setWriteState(each, state) : each));
  return { ...sync, writes, nextSequenceId: sync.nextSequenceId + 1 };
}

/**
 * Returns true when `write` goes out in the same commit as `oldest`, the oldest
 * queued write. Kinds are kept apart because a data source may send its requests
 * side by side, and a row's removal could then arrive before its last edit.
 *
 * A row's removal still goes ahead of its queued edit when a removal of another
 * row was queued before that edit. The data source then refuses the edit.
 */
function isInCommitOf(oldest: Write, write: Write): boolean {
  return write.kind === oldest.kind && write.path === oldest.path && isQueued(write);
}

/** Combined outcomes of settling every `"sent"` write in an answered commit batch. */
type SettledCommit = {
  /** Failed writes to keep at their original positions in `DataSync.writes` (omits saved writes and superseded failures). */
  readonly failedByWrite: ReadonlyMap<SentWrite, FailedWrite>;
  readonly saved: readonly Saved[];
  readonly renamed: readonly RowRenamed[];
  readonly changes: readonly SyncChange[];
};

/** Outcome of settling a single `"sent"` write against its `CommitResult`. */
type SettledWrite = {
  /** Updated `FailedWrite` to keep in `DataSync.writes`, or `null` if the write saved or was superseded by a newer write. */
  readonly failed: FailedWrite | null;
  readonly saved: readonly Saved[];
  readonly renamed: RowRenamed | null;
  readonly changes: readonly SyncChange[];
};

/** Pairs each write in `sent` with its matching `CommitResult` and collects kept failures, confirmed saves, draft renames, and sync changes across the batch. */
function settleCommitWrites(
  writes: readonly Write[],
  sent: readonly SentWrite[],
  results: readonly CommitResult[],
): SettledCommit {
  const failedByWrite = new Map<SentWrite, FailedWrite>();
  const saved: Saved[] = [];
  const renamed: RowRenamed[] = [];
  const changes: SyncChange[] = [];

  for (let index = 0; index < sent.length; index++) {
    const write = sent[index];
    const outcome = settleWrite(writes, write, results[index]);
    if (outcome.failed) failedByWrite.set(write, outcome.failed);
    saved.push(...outcome.saved);
    if (outcome.renamed) renamed.push(outcome.renamed);
    changes.push(...outcome.changes);
  }

  return { failedByWrite, saved, renamed, changes };
}

function settleWrite(writes: readonly Write[], write: SentWrite, result: CommitResult): SettledWrite {
  const { id: writeId, path, operation, promiseId } = write;

  switch (result.kind) {
    case "saved": {
      const answer = result.value ?? {};
      const ownSave = saveOfOperation(path, operation, answer);
      const event: SyncChange = {
        kind: "event",
        event: { kind: "writeSaved", path, writeId, operation, saved: ownSave },
      };
      return {
        failed: null,
        saved: [ownSave, ...savesOfMasterRow(path, answer)],
        renamed: renameOf(path, operation, ownSave),
        changes: [event, ...endPromise(promiseId, "saved")],
      };
    }

    case "refused":
    case "unclear": {
      const failure: WriteFailure = { status: result.kind, reason: result.reason };
      const promiseEnded = endPromise(promiseId, failure.status);
      // Drop superseded failures without `writeFailed` so their older values cannot overwrite newer work on retry.
      if (isSupersededByNewerWrite(writes, write)) {
        return { failed: null, saved: [], renamed: null, changes: promiseEnded };
      }
      const event: SyncChange = { kind: "event", event: { kind: "writeFailed", path, writeId, operation, failure } };
      // Clear `promiseId` because the caller's promise resolves on this first failure, so a later retry will not emit a duplicate `promiseEnded` notice.
      const failed: FailedWrite = { ...setWriteState(write, failure), promiseId: null };
      return { failed, saved: [], renamed: null, changes: [event, ...promiseEnded] };
    }
  }
}

/** Returns true if a newer entry in `writes` overwrites the same cell or removes the same row as `write`. */
function isSupersededByNewerWrite(writes: readonly Write[], write: SentWrite): boolean {
  // Drafts are read-only while committing, so no newer write can target the same draft row.
  if (write.kind === "insert") return false;
  const writeIndex = writes.indexOf(write);
  for (let index = writeIndex + 1; index < writes.length; index++) {
    const newer = writes[index];
    if (newer.path !== write.path || newer.operation.rowKey !== write.operation.rowKey) continue;
    if (newer.kind === "remove") return true;
    if (newer.kind === "set" && write.kind === "set" && newer.operation.colId === write.operation.colId) return true;
  }
  return false;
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
      // The shell validates that saved insert results include `node` before calling `transition`, so this branch is only a defensive guard.
      if (!answer.node) throw new Error("A new row is saved, and the answer does not have it");
      return { kind: "insert", path, node: answer.node };
    case "remove":
      return { kind: "remove", path, rowKey: operation.rowKey };
  }
}

/** Returns the save of the parent master row that `masterValues` reports, or `[]` when the answer has none. */
function savesOfMasterRow(path: LevelPath, { masterValues }: WriteAnswer): readonly Saved[] {
  const above = LevelPath.parent(path);
  if (!masterValues || !above) return [];
  return [{ kind: "values", path: above.parentPath, rowKey: above.parentRowKey, values: masterValues }];
}

/** Returns the `RowRenamed` entry for a saved `"insert"` write whose draft key was replaced by the data source's key, or `null` for other writes. */
function renameOf(path: LevelPath, operation: WriteOperation, saved: Saved): RowRenamed | null {
  if (operation.kind !== "insert" || saved.kind !== "insert") return null;
  return {
    path,
    rowIdBefore: RowId.createForEntity(path, operation.rowKey),
    rowIdAfter: RowId.createForEntity(path, saved.node.rowKey),
  };
}

/** Removes saved and superseded `"sent"` writes from `writes`, and replaces kept failures in place so retries preserve creation order. */
function replaceSettledWrites(
  writes: readonly Write[],
  failedByWrite: ReadonlyMap<SentWrite, FailedWrite>,
): readonly Write[] {
  return writes.flatMap((each) => {
    if (!isSent(each)) return [each];
    const failed = failedByWrite.get(each);
    return failed ? [failed] : [];
  });
}

/** Marks `path` and every open ancestor level above it stale (ignoring closed levels) and returns the resulting `stalePaths`. */
function markLevelAndAncestorsStale(sync: DataSync, path: LevelPath): Pick<SyncTransition, "sync" | "stalePaths"> {
  let next = sync;
  const stalePaths: LevelPath[] = [];
  for (
    let current: LevelPath | undefined = path;
    current !== undefined;
    current = LevelPath.parent(current)?.parentPath
  ) {
    const marked = markStale(next, current);
    next = marked.sync;
    stalePaths.push(...marked.stalePaths);
  }
  return { sync: next, stalePaths };
}

/** Appends the saved edits to `userEditsSavedDuringFetch` on any in-flight fetch for their levels. */
function addUserEditsToFetchesOut(sync: DataSync, saved: readonly Saved[]): DataSync {
  let { levels } = sync;
  for (const path of new Set(saved.map((each) => each.path))) {
    const level = levels.get(path);
    if (level?.load.status !== "fetching") continue;
    const { out } = level.load;
    const userEditsSavedDuringFetch = [...out.userEditsSavedDuringFetch, ...saved.filter((each) => each.path === path)];
    levels = levels.set(path, {
      ...level,
      load: { status: "fetching", out: { ...out, userEditsSavedDuringFetch } },
    });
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
  const out: FetchOut = { stamp, userEditsSavedDuringFetch: [], promiseIds };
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
