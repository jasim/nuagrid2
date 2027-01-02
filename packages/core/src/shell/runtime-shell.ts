// Imperative shell around the pure `transition` function.
//
// `createRuntimeShell` is internal to this directory. `grid-runtime.ts` passes
// the grid's `transition` function and the effect runners that call the host's
// data source into it. The returned shell exposes `dispatch`, the two reload
// methods, the two for the query and the page, the two for going to a row, the three for
// new and removed rows, the three for writes, the four for an edit, `read`, `batch`, `whenIdle`, `on`, `reportError` and `dispose` to host
// code, and exposes `getSnapshot` and `subscribe` to renderers such as React's
// `useSyncExternalStore`, and `onDomNotice` to the renderer that
// carries out focus and scrolling.
//
// The shell does not inspect grid concepts such as rows, cells, cursors, or
// writes, so all domain rules stay inside `transition`.
//
// Data flow:
//   Command ─▶ transition(state, input) ─▶ { state, invalidation, notices, reply }
//                  ▲                           │       │
//                  │ ticket, result            │       ▼
//                  │                           │   select(state, topic)
//   running effects ◀── start and cancel to ───┘       │
//                       match state's effects          ▼
//                                   SnapshotStore (cache, shallowEquals, notify)
//
// Dispatch and delivery:
// `dispatch(command)` runs `transition` synchronously so callers (including
// listeners that dispatch again during a callback) always receive their `Reply`
// immediately. After `transition` returns, the shell runs a drain loop that
// repeats three steps until nothing is left to do:
//   1. Reconcile running effects against the current state.
//   2. Feed any results emitted by those effects back into `transition`.
//   3. Deliver queued topic invalidations to subscribers, then the notices,
//      in the order the transitions made them: each `dom` notice to the
//      `onDomNotice` listeners, an event to the listeners `on` registered,
//      `cellActivated` to the function its column has for it, and `promiseEnded`
//      to the promise it ends.
// Once nothing is left, no batch is open and no request is out, those who wait
// in `whenIdle` are answered, by `deliver` too.
// Because delivery happens last, any effect that emits a result synchronously
// finishes before listeners run and before `dispatch` returns. Also, because
// delivery runs after `transition` returns, listeners always see complete
// transitions in order and never re-enter `transition` while it is running.
//
// `batch(fn)` defers delivery until the outermost `batch` call finishes. While
// a batch is open, the shell queues invalidations and then delivers them as one,
// so each affected topic notifies its subscribers at most once.
//
// Promises:
// `transition` names a promise by a number, and only what the promise waits
// for holds that number. The shell keeps the resolvers of those a caller of
// `refetchImmediate`, `setQuery`, `setPage`, `focusRow`, `submitDraft` or `removeRows` was handed, from before any
// effect runs, since a data source may answer at once, and before the notices of
// the command are delivered, since a new row that is removed ends its promise in
// them, and so does a `focusRow` to a loaded row. `removeRows` has a promise for each row, and its caller one for them all.
// A number nobody was handed a promise for (the command sent through `dispatch`)
// ends unheard. `deliver` is the one place
// that resolves or rejects a promise (check 18 of `scripts/checks.mjs`), after
// it has notified the topics. What React queued when it was notified therefore
// runs before what follows the host's `await`, which finds the new rows mounted.
//
// Running and cancelling effects:
// `state.effects` lists the effects that should be running as a persistent map,
// keyed by a ticket that changes whenever the effect's work changes. After a
// transition, the shell compares that map to the previous one using
// `PersistentMap.diff`. Because `PersistentMap` shares unchanged subtrees, `PersistentMap.diff` only visits
// entries that were added or removed. That keeps effect updates proportional to
// the number of effects that changed, even when many effects are already
// running. The shell starts each added effect and cancels each removed effect.
// As a result, `transition` never emits explicit cancel instructions, because
// removing an effect from the state cancels it automatically.
//
// Each effect is started with an `emit` of its own, which puts the effect's
// ticket on whatever it reports. `transition` ignores a ticket the state no
// longer has, so a result that comes too late needs no check here. An effect
// that throws when it is started reports `failed`, as one that fails later
// does, so the state never waits for work that is not running.
//
// Snapshots and subscriptions:
// The shell delegates snapshot management to `createSnapshotStore`
// (`./store/snapshot-store.ts`). That store caches selected snapshots,
// invalidates only affected topic prefixes, skips notifying subscribers when a
// snapshot's fields did not change, drops cached snapshots that have no
// subscribers, and isolates errors thrown by listeners.
//
// Faults and disposal:
// If `transition` throws, the shell marks the runtime as faulted, cancels all
// running effects, rejects every promise it holds, and tells the `fault`
// listeners. The errors and the ends of writes still queued are told first, since
// no state need hold them; the rest of the queue is dropped. The `fault` listeners matter because
// an error can happen while processing an effect result, where there is no
// `dispatch` caller to catch a thrown exception. While
// faulted, the shell shows the last valid state with `life: "faulted"`, notifies
// `grid` subscribers once, and rejects every command except `dispose`. Nothing
// is out then, so `whenIdle` resolves.
//
// `dispose` is a command handled by `transition` like any other command. When
// `transition` returns a state whose `life` is `"disposed"`, the shell notifies
// subscribers of `grid`, at once and even in a batch, so renderers can unmount.
// With that go the errors, the ends of writes and the ended promises still
// queued, which no later transition would name again; a cursor move or a `dom` notice
// means nothing any more. Then the shell clears all listeners and cached
// snapshots.

import {
  createFailure,
  hasRequestOut,
  NO_EFFECTS,
  type GridEffect,
  type EffectResult,
  type EffectResultOf,
  type Ticket,
} from "../core/effects";
import type { DomNotice, GridNotice, PromiseOutcome } from "../core/notices";
import type {
  CellActivation,
  CellActivationContext,
  CellEditorStart,
  ColId,
  CommitTarget,
  DraftRow,
  LevelPath,
  LevelRow,
  PageRequest,
  PromiseId,
  Query,
  RowId,
  RowKey,
  WriteEvent,
  WriteOutcome,
} from "../core/shared";
import type {
  CursorLocation,
  EditReport,
  FetchOutcome,
  FocusRowOutcome,
  GridCommand,
  GridInput,
  GridReply,
  GridState,
  GridTransition,
} from "../core/transition";
import { Invalidation, select, topics, type SelectorState, type Topic } from "../selectors";
import { createListenerSet, reportHostError, type ListenerSet } from "./store/listener-set";
import { createSnapshotStore } from "./store/snapshot-store";

/**
 * How to do each kind of outside work. A runner starts it and returns how to
 * cancel it. It may call `emit` at once or later, and it may throw, which
 * counts as that kind's failure.
 */
export type EffectRunners = {
  readonly [Kind in GridEffect["kind"]]: (
    effect: Extract<GridEffect, { readonly kind: Kind }>,
    emit: (result: EffectResultOf[Kind]) => void,
  ) => () => void;
};

export type RuntimeShellOptions = {
  readonly initialState: GridState;
  readonly transition: (state: GridState, input: GridInput) => GridTransition;
  readonly effectRunners: EffectRunners;
};

/** The events a host can listen to with `on`, and what each hands its listeners. */
export type GridEvents = {
  /** The cursor is somewhere else than before the input: there. One input makes at most one, however often it moved the cursor. */
  readonly cursorChanged: CursorLocation;
  /** The data source saved a write, once for each. `saved` is what the row now has. The level need not be open. */
  readonly writeSaved: Extract<WriteEvent, { readonly kind: "writeSaved" }>;
  /**
   * The data source refused a write, or could not say whether it saved it, as when
   * the call threw: `failure` says which, and why. The write waits for
   * `retryWrite` or `cancelWrite`. Not said of a write whose cell was written again
   * while it was being saved: that newer write is the one that counts.
   */
  readonly writeFailed: Extract<WriteEvent, { readonly kind: "writeFailed" }>;
  /**
   * The user opened a row of a level whose `options.activatesRowsOn` allows it, or
   * the host did with the command `activateRow`. The host shows what it has for the row.
   */
  readonly rowActivated: { readonly row: LevelRow; readonly path: LevelPath };
  /**
   * The host's own code failed: a level's rows could not be had or shown, which
   * the level's `status` and `error` say too, the data source could not be
   * listened to, the action of a cell failed, or a listener threw. Also what
   * `reportError` was given. With no listener it goes to `globalThis.reportError`,
   * or to the console.
   */
  readonly error: unknown;
  /**
   * The grid itself broke, by this error: it takes no command but `dispose`, and
   * its views can still be read. With no listener it goes where an `error` with
   * none does.
   */
  readonly fault: unknown;
};

/**
 * What a method that is awaited resolves with, in the shape of a `GridReply`: how
 * what it waited for ended, or why the grid refused the command and nothing was
 * started. So "disposed" as an outcome was accepted before the grid or the level
 * ended, and as a refusal it never was.
 */
export type GridAwaitedReply<Outcome> =
  { readonly ok: true; readonly outcome: Outcome } | Extract<GridReply, { readonly ok: false }>;

export type RuntimeShell = {
  /** Execute a command synchronously through `transition` and deliver updates. */
  dispatch(command: GridCommand): GridReply;
  /**
   * The rows of the level at `path` are out of date: fetch them now if the level
   * is shown, and otherwise once it is. In a grid of `mountedRows: "reported"` the
   * rows above it must be mounted too. A fetch that is out finishes first, and
   * one more follows it. There is nothing to wait for. A level that was never
   * opened has none, and is refused with `noSuchLevel`.
   */
  refetchWhenShown(path: LevelPath): GridReply;
  /**
   * Fetch the rows of the level at `path` now, and wait for them. The `outcome` is
   * "ready" once rows read after this call are in the grid and its listeners were
   * told, "error" when that failed, "disposed" when the level closed or the grid
   * was disposed first. The level may be hidden, and its row need never have been
   * expanded: a collapsed row stays so. A refused command fetches nothing: the
   * `refusal` is `noSuchRow` when the level above does not list the row, and
   * `noSuchLevel` when the level above was never opened itself or the schema has
   * no such level. Rejects only when the grid has faulted, or does while it waits.
   */
  refetchImmediate(path: LevelPath): Promise<GridAwaitedReply<FetchOutcome>>;
  /**
   * Sort and filter the open level at `path` by `query`, which replaces the whole
   * query that it has, and show the first page. The rows on screen stay until the
   * new ones come. The `outcome` is as that of `refetchImmediate`, or "unchanged"
   * when the level has an equal query already, which fetches nothing. After
   * "error" the level keeps its rows and the new query, and `refetchImmediate`
   * tries again. An edit open in the level is saved first, and the call is refused
   * with `editUnparsed` while its editor holds text its column cannot parse.
   */
  setQuery(path: LevelPath, query: Query): Promise<GridAwaitedReply<FetchOutcome | "unchanged">>;
  /**
   * Show another page of the open level at `path`, with the query it has. The
   * rest is as for `setQuery`. Refused with `noSuchPage` for a number that is not
   * a whole number from 1.
   */
  setPage(path: LevelPath, page: PageRequest): Promise<GridAwaitedReply<FetchOutcome | "unchanged">>;
  /**
   * Put the cursor on the row `rowId` and scroll to it: on its cell in `colId`, or else
   * in the column that the cursor was last in on that level. The row need not be listed:
   * the rows above it are expanded, and where a level on the way has no rows yet, the
   * grid waits for its first answer. The `outcome` is "found" once the cursor is on
   * the row; "notThere" when its level is loaded whole without it, "cannotFind" when
   * it is not on the loaded page, and "failed" when the rows could not be fetched.
   * It is "cancelled" when the user moves the cursor meanwhile, when another
   * `focusRow` begins, and when the level that is waited for gets another query, page
   * or closes; and "disposed" when the grid was disposed first.
   *
   * The grid turns no page and clears no filter: do that first, and wait for it. An
   * open edit is saved first. Refused with `editUnparsed` while its editor holds
   * text its column cannot parse, with `noSuchLevel` when the schema has no level
   * for the row, and with `noSuchColumn` when that level has no such column. Rejects only when the grid has faulted, or does while it waits.
   */
  focusRow(
    rowId: RowId,
    options?: Pick<Extract<GridCommand, { readonly do: "focusRow" }>, "colId" | "focus" | "scroll">,
  ): Promise<GridAwaitedReply<FocusRowOutcome>>;
  /** End a `focusRow` that waits. The cursor stays where it is. Nothing happens when none waits. */
  cancelFocusRow(): GridReply;
  /**
   * Write cells of rows that the level at `path` lists, shown or hidden: they
   * have the new values at once, and the data source is asked to save them.
   * One cell that cannot be written refuses the call, and then none is. There is
   * nothing to wait for: `writeSaved` or `writeFailed` says how a save ended, and `whenIdle` waits for it.
   */
  writeCells(path: LevelPath, cells: Extract<GridCommand, { readonly do: "writeCells" }>["cells"]): GridReply;
  /**
   * Add a new row with `values` below the rows of the open level at `path`, and
   * above the summary and static rows that end it, such as a total. The reply
   * has its `rowId`. It is not sent to the data source until `submitDraft`, or until the
   * user leaves it after typing in it. Refused with `notWritable` unless the
   * level's `options.canCreateDrafts` is set and its data source can write it, and
   * on a page that is not the last: go to the last page first.
   */
  addDraft(path: LevelPath, values?: DraftRow["values"]): GridReply;
  /**
   * Save the new row `rowKey` of the level at `path`, and wait for the answer. The
   * `outcome` is "saved" once the row that the data source has is in the grid,
   * under the key it gave it, and listeners were told; "refused" or "unclear" when
   * it was not saved, and the row then waits for `submitDraft`, `retryWrite` or
   * `cancelWrite`; "cancelled" when the row was removed before it was sent, and
   * "disposed" when the grid was before the answer. Refused with `notADraft` for a
   * row that is not new. Rejects only when the grid has faulted, or does while it
   * waits.
   */
  submitDraft(path: LevelPath, rowKey: RowKey): Promise<GridAwaitedReply<WriteOutcome>>;
  /**
   * Remove rows of the level at `path`, and wait for all the answers. The
   * `outcome` has that of each row, in the order of `rowKeys`, with a row named
   * twice counted once. A row stays listed, read-only, until the data source has
   * removed it: "saved" says that it has, and after "refused" or "unclear" the row
   * is there with its failed write. A new row that is not being saved goes at once,
   * which is "cancelled". One row that cannot be removed refuses the call, and
   * then none is. Rejects as `submitDraft` does.
   */
  removeRows(path: LevelPath, rowKeys: readonly RowKey[]): Promise<GridAwaitedReply<readonly WriteOutcome[]>>;
  /** Save a failed write again. The view of its cell or row, `topics.failedWrites` and `writeFailed` name it by `writeId`. */
  retryWrite(path: LevelPath, writeId: number): GridReply;
  /** Take back a write that failed or was not sent yet. Its cell shows the row's own value again, a new row goes, and a row that was to be removed stays. */
  cancelWrite(path: LevelPath, writeId: number): GridReply;
  /**
   * Open the editor of the cell `at`, or of the cursor's cell when it is left
   * out. The cursor goes to the cell, and the editor is told that `start` opened
   * it. Refused with `notEditable` where the cell's view says it is not `isEditable`.
   */
  openEdit(start: CellEditorStart, at?: { readonly rowId: RowId; readonly colId: ColId }): GridReply;
  /** For an editor: what it holds now, to be written if something else than the editor ends the edit. The cell's view names the edit by `edit.editId`. */
  reportEditValue(editId: number, report: EditReport): GridReply;
  /**
   * End the edit and write `value`, or what its editor last reported when that is
   * undefined, then move the cursor as `then` says. Refused with `editUnparsed`
   * while the editor holds text its column cannot parse.
   */
  commitEdit(editId: number, value?: unknown, then?: CommitTarget): GridReply;
  /** End the edit and write nothing. */
  cancelEdit(editId: number): GridReply;
  /** Defer notifications until the outermost `batch` completes. */
  batch(fn: () => void): void;
  /** Dispatch `dispose`. Safe to call again, and after a fault. */
  dispose(): void;

  /**
   * Resolves once no request to the data source is out and listeners were told
   * of all that came of them: at once when that is so now, and never inside a
   * batch. A fetch that is out for a hidden level counts; one that will be sent
   * once the level is shown does not. A disposed or faulted grid is idle.
   */
  whenIdle(): Promise<void>;
  /**
   * Calls `listener` each time `event` happens, after the topics that changed
   * with it were delivered. Returns an idempotent remover; disposing the grid
   * removes it too. A listener that throws stops no other.
   */
  on<Event extends keyof GridEvents>(event: Event, listener: (payload: GridEvents[Event]) => void): () => void;
  /** Hands `error` to the `error` listeners, as the grid does with those it meets. For a renderer. */
  reportError(error: unknown): void;

  // -- Host queries --
  /** Uncached point-in-time view selected from the current state. */
  read<View>(topic: Topic<View>): View;

  // -- Renderer store (`useSyncExternalStore`) --
  /** Cached, referentially stable view; updates only when a field changes. */
  getSnapshot<View>(topic: Topic<View>): View;
  /** Subscribe to changes on one topic; returns an idempotent unsubscribe function. */
  subscribe<View>(topic: Topic<View>, listener: () => void): () => void;

  // -- Renderer DOM requests --
  /**
   * Hands `listener` each `dom` notice, in order, after the topics of its
   * transition are delivered: the renderer focuses or scrolls once it has
   * mounted them. A renderer registers one for the whole grid. Returns an
   * idempotent remover; disposing the grid removes it too.
   */
  onDomNotice(listener: (notice: DomNotice) => void): () => void;
};

/** What `deliver` tells those outside: what a transition made, or what the shell alone knows. */
type Delivery = Pick<GridTransition, "invalidation"> & { readonly notices: readonly ShellNotice[] };

type ShellNotice =
  | GridNotice
  /** `transition` threw `error`. */
  | { readonly kind: "fault"; readonly error: unknown }
  /** No request is out, and nothing is left to deliver. */
  | { readonly kind: "idle" };

type AcceptedReply = Extract<GridReply, { readonly ok: true }>;
type AwaitedOutcome<Outcome> = Extract<GridAwaitedReply<Outcome>, { readonly ok: true }>;

/** How a promise that was handed out is ended. Only `deliver` calls them. */
type PromiseResolvers<Value> = {
  readonly resolve: (value: Value) => void;
  readonly reject: (error: unknown) => void;
};

const GRID_INVALIDATION: Invalidation = Invalidation.create([topics.grid()]);
const IDLE: Delivery = { invalidation: Invalidation.NONE, notices: [{ kind: "idle" }] };

export function createRuntimeShell({ initialState, transition, effectRunners }: RuntimeShellOptions): RuntimeShell {
  let state = initialState;
  // What everyone outside reads: `state`, or a faulted copy of it once
  // `transition` has thrown. `selectorState.life` is the one record of the runtime's life.
  let selectorState: SelectorState = state;
  let isInTransition = false;
  let isDraining = false;
  let batchDepth = 0;

  const toDeliver: Delivery[] = [];

  // The promises callers hold: by the id that `promiseEnded` will name, and
  // those of `whenIdle`.
  const heldPromises = new Map<PromiseId, PromiseResolvers<AwaitedOutcome<PromiseOutcome>>>();
  const idleWaiters: PromiseResolvers<void>[] = [];

  // What the state asked for when it was last looked at, how to cancel each of
  // those, and what they have emitted that `transition` has not been given.
  let runningEffects = NO_EFFECTS;
  const cancelByTicket = new Map<Ticket, () => void>();
  let emitted: GridInput[] = [];

  // An `error` listener that throws is reported to the environment, and not to itself.
  const eventListeners: { readonly [Event in keyof GridEvents]: ListenerSet<[GridEvents[Event]]> } = {
    cursorChanged: createListenerSet(reportError),
    writeSaved: createListenerSet(reportError),
    writeFailed: createListenerSet(reportError),
    rowActivated: createListenerSet(reportError),
    error: createListenerSet(),
    fault: createListenerSet(reportError),
  };
  const store = createSnapshotStore<SelectorState>({ select, onListenerError: reportError });
  const domListeners = createListenerSet<[DomNotice]>(reportError);

  function reportError(error: unknown): void {
    notifyOrReport(eventListeners.error, error);
  }

  function enterFault(error: unknown): void {
    selectorState = { ...state, life: "faulted" };
    emitted = [];
    const saidOnce = toDeliver
      .splice(0)
      .flatMap(({ notices }) =>
        notices.filter(({ kind }) => kind === "error" || kind === "writeSaved" || kind === "writeFailed"),
      );
    deliver([{ invalidation: GRID_INVALIDATION, notices: [...saidOnce, { kind: "fault", error }] }]);
  }

  /** The grid has been disposed: let go of everyone. */
  function releaseListeners(): void {
    store.clear();
    domListeners.clear();
    for (const listeners of Object.values(eventListeners)) listeners.clear();
  }

  /** Tells those outside: whoever watches a topic first, then whoever each notice is for. The one place that ends a promise. */
  function deliver(deliveries: readonly Delivery[]): void {
    const isLive = selectorState.life === "live";
    // Whoever draws a grid that ended takes all of it down.
    const invalidation = isLive
      ? deliveries.reduce((all, delivery) => Invalidation.union(all, delivery.invalidation), Invalidation.NONE)
      : GRID_INVALIDATION;
    store.notify(selectorState, invalidation);
    store.dropUnusedSnapshots();

    for (const notice of deliveries.flatMap(({ notices }) => notices)) {
      switch (notice.kind) {
        case "dom":
          if (isLive) domListeners.notify(notice);
          break;
        case "cursorChanged":
          if (isLive) eventListeners.cursorChanged.notify(notice.location);
          break;
        case "writeSaved":
          eventListeners.writeSaved.notify(notice);
          break;
        case "writeFailed":
          eventListeners.writeFailed.notify(notice);
          break;
        case "cellActivated":
          void runCellActivation(notice.activation, notice.context);
          break;
        case "rowActivated":
          eventListeners.rowActivated.notify({ row: notice.row, path: notice.path });
          break;
        case "error":
          reportError(notice.error);
          break;
        case "promiseEnded":
          heldPromises.get(notice.promiseId)?.resolve({ ok: true, outcome: notice.outcome });
          heldPromises.delete(notice.promiseId);
          break;
        case "fault":
          for (const { reject } of heldPromises.values()) reject(notice.error);
          heldPromises.clear();
          notifyOrReport(eventListeners.fault, notice.error);
          break;
        case "idle":
          for (const { resolve } of idleWaiters.splice(0)) resolve();
          break;
      }
    }
  }

  /**
   * Calls the host's function for the action of a cell. It is called at once, and
   * not from a promise or a timer, because a browser lets a page open a tab only
   * while a key press is being handled.
   */
  async function runCellActivation(activation: CellActivation, context: CellActivationContext): Promise<void> {
    try {
      await activation.run(context);
    } catch (error) {
      reportError(error);
    }
  }

  /** Cancels and starts effects until those running are those the state asks for. */
  function reconcileEffects(): void {
    const wanted = selectorState.life === "faulted" ? NO_EFFECTS : state.effects;
    if (wanted === runningEffects) return;
    const { added, removed } = wanted.diff(runningEffects);
    runningEffects = wanted;

    for (const [ticket] of removed) {
      const cancel = cancelByTicket.get(ticket);
      cancelByTicket.delete(ticket);
      try {
        cancel?.();
      } catch (error) {
        // Nothing waits for an effect that is cancelled, so there is nobody to tell but the host.
        reportError(error);
      }
    }
    for (const [ticket, effect] of added) {
      start(ticket, effect);
    }
  }

  function start(ticket: Ticket, effect: GridEffect): void {
    const emit = (result: EffectResult) => {
      if (selectorState.life === "faulted") return;
      emitted.push({ kind: "result", ticket, result });
      drain();
    };
    // `EffectRunners` pairs each kind with its runner, which TypeScript cannot follow through a lookup.
    const runEffect = effectRunners[effect.kind] as (
      effect: GridEffect,
      emit: (result: EffectResult) => void,
    ) => () => void;
    try {
      cancelByTicket.set(ticket, runEffect(effect, emit));
    } catch (error) {
      emit(createFailure(effect, error));
    }
  }

  function drain(): void {
    // Host code that `transition` runs, such as a getter on a row, may emit.
    // Whoever called `transition` drains after it.
    if (isDraining || isInTransition) return;
    isDraining = true;
    try {
      for (;;) {
        reconcileEffects();
        if (emitted.length > 0) {
          const inputs = emitted;
          emitted = [];
          for (const input of inputs) {
            if (selectorState.life === "faulted") break;
            try {
              advance(input);
            } catch {
              // A fault, which its listeners were told of.
            }
          }
        } else if (batchDepth > 0) {
          break;
        } else if (toDeliver.length > 0) {
          deliver(toDeliver.splice(0));
        } else if (idleWaiters.length > 0 && !hasRequestOut(runningEffects)) {
          deliver([IDLE]);
        } else {
          break;
        }
      }
    } finally {
      isDraining = false;
    }
  }

  function advance(input: GridInput): GridReply {
    if (isInTransition) {
      throw new Error("Re-entrant dispatch inside transition");
    }
    if (selectorState.life === "faulted" && !(input.kind === "command" && input.command.do === "dispose")) {
      throw new Error("The grid has faulted");
    }

    isInTransition = true;
    let next: GridTransition;
    try {
      next = transition(state, input);
    } catch (error) {
      isInTransition = false;
      enterFault(error);
      throw error;
    }
    isInTransition = false;

    const stateBefore = state;
    state = next.state;
    selectorState = state; // After a fault too: only `dispose` gets here then, and it ends the grid.
    if (next.state !== stateBefore || next.notices.length > 0) {
      toDeliver.push({ invalidation: next.invalidation, notices: next.notices });
    }
    if (stateBefore.life === "live" && selectorState.life === "disposed") {
      deliver(toDeliver.splice(0));
      releaseListeners();
    }
    return next.reply;
  }

  function dispatch(command: GridCommand): GridReply {
    try {
      return advance({ kind: "command", command });
    } finally {
      // After a fault too, which cancels what was running.
      drain();
    }
  }

  /**
   * `dispatch` of `command`, for what it started to be waited for: `waitForOutcome`
   * holds the promises whose ids are in the reply. They are held before `drain`,
   * in which an effect may run and end one, or a notice of the command itself
   * may. What `dispatch` would throw, it rejects with.
   */
  function sendAndWait<Outcome>(
    command: GridCommand,
    waitForOutcome: (reply: AcceptedReply) => Promise<GridAwaitedReply<Outcome>>,
  ): Promise<GridAwaitedReply<Outcome>> {
    try {
      const reply = advance({ kind: "command", command });
      return reply.ok ? waitForOutcome(reply) : Promise.resolve(reply);
    } catch (error) {
      return Promise.reject(error);
    } finally {
      drain();
    }
  }

  /**
   * How what the promise `promiseId` waits for ends. The caller says which
   * `Outcome` that is, by the command it sent: a fetch ends in a `FetchOutcome`, a
   * save in a `WriteOutcome` and a `focusRow` in a `FocusRowOutcome`, which a
   * `promiseEnded` notice does not tell apart.
   */
  function holdOutcome<Outcome extends PromiseOutcome>(
    promiseId: PromiseId | undefined,
  ): Promise<AwaitedOutcome<Outcome>> {
    if (promiseId === undefined) throw new Error("A command that is waited for was accepted without a promiseId");
    const held = createHeldPromise<AwaitedOutcome<PromiseOutcome>>((resolvers) =>
      heldPromises.set(promiseId, resolvers),
    );
    return held as Promise<AwaitedOutcome<Outcome>>;
  }

  /** The end of the fetch that a new query or page started. One the level had already started none. */
  function holdNewRows({ settled, promiseId }: AcceptedReply): Promise<AwaitedOutcome<FetchOutcome | "unchanged">> {
    return settled ? Promise.resolve({ ok: true, outcome: settled }) : holdOutcome<FetchOutcome>(promiseId);
  }

  drain(); // Starts what the initial state asks for.

  return {
    dispatch,

    refetchImmediate(path) {
      return sendAndWait({ do: "refetchImmediate", path }, ({ promiseId }) => holdOutcome<FetchOutcome>(promiseId));
    },

    setQuery(path, query) {
      return sendAndWait({ do: "setQuery", path, query }, holdNewRows);
    },

    setPage(path, page) {
      return sendAndWait({ do: "setPage", path, page }, holdNewRows);
    },

    focusRow(rowId, options) {
      return sendAndWait({ do: "focusRow", rowId, ...options }, ({ promiseId }) =>
        holdOutcome<FocusRowOutcome>(promiseId),
      );
    },

    cancelFocusRow() {
      return dispatch({ do: "cancelFocusRow" });
    },

    refetchWhenShown(path) {
      return dispatch({ do: "refetchWhenShown", path });
    },

    writeCells(path, cells) {
      return dispatch({ do: "writeCells", path, cells });
    },

    addDraft(path, values) {
      return dispatch({ do: "addDraft", path, values });
    },

    submitDraft(path, rowKey) {
      return sendAndWait({ do: "submitDraft", path, rowKey }, ({ promiseId }) => holdOutcome<WriteOutcome>(promiseId));
    },

    removeRows(path, rowKeys) {
      return sendAndWait({ do: "removeRows", path, rowKeys }, async ({ promiseIds = [] }) => {
        const ended = await Promise.all(promiseIds.map((promiseId) => holdOutcome<WriteOutcome>(promiseId)));
        return { ok: true, outcome: ended.map(({ outcome }) => outcome) };
      });
    },

    retryWrite(path, writeId) {
      return dispatch({ do: "retryWrite", path, writeId });
    },

    cancelWrite(path, writeId) {
      return dispatch({ do: "cancelWrite", path, writeId });
    },

    openEdit(start, at) {
      return dispatch({ do: "openEdit", at, start });
    },

    reportEditValue(editId, report) {
      return dispatch({ do: "reportEditValue", editId, report });
    },

    commitEdit(editId, value, then) {
      return dispatch({ do: "commitEdit", editId, value, then });
    },

    cancelEdit(editId) {
      return dispatch({ do: "cancelEdit", editId });
    },

    whenIdle() {
      const idle = createHeldPromise<void>((resolvers) => idleWaiters.push(resolvers));
      drain(); // Answers it at once when the grid is idle already.
      return idle;
    },

    on(event, listener) {
      if (selectorState.life === "disposed") {
        return () => {};
      }
      return eventListeners[event].subscribe(listener);
    },

    reportError,

    read(topic) {
      return select(selectorState, topic);
    },

    getSnapshot(topic) {
      return store.getSnapshot(selectorState, topic);
    },

    subscribe(topic, listener) {
      if (selectorState.life === "disposed") {
        return () => {};
      }
      return store.subscribe(selectorState, topic, listener);
    },

    onDomNotice(listener) {
      if (selectorState.life === "disposed") {
        return () => {};
      }
      return domListeners.subscribe(listener);
    },

    batch(fn) {
      batchDepth++;
      try {
        fn();
      } finally {
        batchDepth--;
        drain();
      }
    },

    dispose() {
      if (selectorState.life !== "disposed") dispatch({ do: "dispose" });
    },
  };
}

/** Calls `listeners` with `error`, or reports it to the environment when there are none, so that it never goes unheard. */
function notifyOrReport(listeners: ListenerSet<[unknown]>, error: unknown): void {
  if (listeners.size() === 0) reportHostError(error);
  else listeners.notify(error);
}

/** A promise to hand out, whose resolvers `holdResolvers` files for `deliver`. */
function createHeldPromise<Value>(holdResolvers: (resolvers: PromiseResolvers<Value>) => void): Promise<Value> {
  return new Promise<Value>((resolve, reject) => holdResolvers({ resolve, reject }));
}
