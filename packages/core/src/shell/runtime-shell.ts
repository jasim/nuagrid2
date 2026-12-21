// Imperative shell around the pure `transition` function.
//
// `createRuntimeShell` is internal to this directory. `grid-runtime.ts` passes
// the grid's `transition` function and the effect runners that call the host's
// data source into it. The returned shell exposes `dispatch`, `read`, `batch`, and
// `dispose` to host code, and exposes `getSnapshot` and `subscribe` to
// renderers such as React's `useSyncExternalStore`, and `onDomRequest` to the
// renderer that carries out focus and scrolling.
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
//                                   SnapshotStore (cache, shallowEqual, notify)
//
// Dispatch and delivery:
// `dispatch(command)` runs `transition` synchronously so callers (including
// listeners that dispatch again during a callback) always receive their `Reply`
// immediately. After `transition` returns, the shell runs a drain loop that
// repeats three steps until nothing is left to do:
//   1. Reconcile running effects against the current state.
//   2. Feed any results emitted by those effects back into `transition`.
//   3. Deliver queued topic invalidations to subscribers, then the notices:
//      each `dom` notice to the `onDomRequest` listeners, and every other to
//      `onNotice`, in the order the transitions made them.
// Because delivery happens last, any effect that emits a result synchronously
// finishes before listeners run and before `dispatch` returns. Also, because
// delivery runs after `transition` returns, listeners always see complete
// transitions in order and never re-enter `transition` while it is running.
//
// `batch(fn)` defers delivery until the outermost `batch` call finishes. While
// a batch is open, the shell queues invalidations and then delivers them as one,
// so each affected topic notifies its subscribers at most once.
//
// Running and cancelling effects:
// `state.effects` lists the effects that should be running as a persistent map,
// keyed by a ticket that changes whenever the effect's work changes. After a
// transition, the shell compares that map to the previous one using
// `PMap.diff`. Because `PMap` shares unchanged subtrees, `PMap.diff` only visits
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
// running effects, and calls `onFault`. Calling `onFault` matters because an
// error can happen while processing an effect result, where there is no
// `dispatch` caller to catch a thrown exception. While faulted, the shell shows
// the last valid state with `life: "faulted"`, notifies `grid` subscribers
// once, and rejects every command except `dispose`.
//
// `dispose` is a command handled by `transition` like any other command. When
// `transition` returns a state whose `life` is `"disposed"`, the shell notifies
// subscribers of the topics it reports, at once and even in a batch, so
// renderers can unmount, and then clears all listeners, `onDomRequest`'s
// among them, and cached snapshots.

import {
  createFailure,
  NO_EFFECTS,
  type GridEffect,
  type EffectResult,
  type EffectResultOf,
  type Ticket,
} from "../core/effects";
import type { DomNotice, GridNotice } from "../core/notices";
import type { GridCommand, GridInput, GridReply, GridState, GridTransition } from "../core/transition";
import { Invalidation, select, topics, type SelectorState, type Topic } from "../selectors";
import { createListenerSet, reportHostError, type HostErrorReporter } from "./store/listener-set";
import { createSnapshotStore } from "./store/snapshot-store";

/**
 * How to do each kind of outside work. A runner starts it and returns how to
 * cancel it. It may call `emit` at once or later, and it may throw, which
 * counts as that kind's failure.
 */
export type EffectRunners = {
  readonly [K in GridEffect["kind"]]: (
    effect: Extract<GridEffect, { readonly kind: K }>,
    emit: (result: EffectResultOf[K]) => void,
  ) => () => void;
};

export type RuntimeShellOptions = {
  readonly initialState: GridState;
  readonly transition: (state: GridState, input: GridInput) => GridTransition;
  readonly effectRunners: EffectRunners;
  /** Called with each notice but a `dom` one, which goes to the `onDomRequest` listeners. */
  readonly onNotice?: (notice: Exclude<GridNotice, DomNotice>) => void;
  /** Called when a listener, or the cancelling of an effect, throws. */
  readonly onHostError?: HostErrorReporter;
  readonly onFault?: (error: unknown) => void;
  readonly onDispose?: () => void;
};

export type RuntimeShell = {
  /** Execute a command synchronously through `transition` and deliver updates. */
  dispatch(command: GridCommand): GridReply;
  /** Defer notifications until the outermost `batch` completes. */
  batch(fn: () => void): void;
  /** Dispatch `dispose`. Safe to call again, and after a fault. */
  dispose(): void;

  // -- Host queries --
  /** Uncached point-in-time view selected from the current state. */
  read<V>(topic: Topic<V>): V;

  // -- Renderer store (`useSyncExternalStore`) --
  /** Cached, referentially stable view; updates only when a field changes. */
  getSnapshot<V>(topic: Topic<V>): V;
  /** Subscribe to changes on one topic; returns an idempotent unsubscribe function. */
  subscribe<V>(topic: Topic<V>, listener: () => void): () => void;

  // -- Renderer DOM requests --
  /**
   * Hands `listener` each `dom` notice, in order, after the topics of its
   * transition are delivered: the renderer focuses or scrolls once it has
   * drawn them. A renderer registers one for the whole grid. Returns an
   * idempotent remover; disposing the grid removes it too.
   */
  onDomRequest(listener: (notice: DomNotice) => void): () => void;
};

type QueuedDelivery = Pick<GridTransition, "invalidation" | "notices">;

const GRID_INVALIDATION: Invalidation = Invalidation.of([topics.grid()]);

export function createRuntimeShell({
  initialState,
  transition,
  effectRunners,
  onNotice,
  onHostError,
  onFault,
  onDispose,
}: RuntimeShellOptions): RuntimeShell {
  let state = initialState;
  // What everyone outside reads: `state`, or a faulted copy of it once
  // `transition` has thrown. `selectorState.life` is the one record of the runtime's life.
  let selectorState: SelectorState = state;
  let isInTransition = false;
  let isDraining = false;
  let batchDepth = 0;

  const toDeliver: QueuedDelivery[] = [];

  // What the state asked for when it was last looked at, how to cancel each of
  // those, and what they have emitted that `transition` has not been given.
  let runningEffects = NO_EFFECTS;
  const cancelByTicket = new Map<Ticket, () => void>();
  let emitted: GridInput[] = [];

  const store = createSnapshotStore<SelectorState>({ select, onListenerError: onHostError });
  const domListeners = createListenerSet<[DomNotice]>(onHostError);

  function enterFault(error: unknown): void {
    selectorState = { ...state, life: "faulted" };
    emitted = [];
    toDeliver.length = 0;
    store.notify(selectorState, GRID_INVALIDATION);
    store.dropUnusedSnapshots();
    onFault?.(error);
  }

  /** The grid has been disposed: tell those who watch `ended`, once, then let go of everyone. */
  function release(ended: Invalidation): void {
    toDeliver.length = 0;
    store.notify(selectorState, ended);
    store.clear();
    domListeners.clear();
    onDispose?.();
  }

  function deliver(deliveries: readonly QueuedDelivery[]): void {
    // Once the grid is disposed, `release` has told everyone.
    if (selectorState.life === "live") {
      const merged = deliveries.reduce((all, delivery) => Invalidation.union(all, delivery.invalidation), Invalidation.none);
      store.notify(selectorState, merged);
      store.dropUnusedSnapshots();
    }
    for (const delivery of deliveries) {
      for (const notice of delivery.notices) {
        if (notice.kind === "dom") domListeners.notify(notice);
        else onNotice?.(notice);
      }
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
        reportHostError(error, onHostError);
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
              // A fault, which `onFault` was told of.
            }
          }
        } else if (toDeliver.length > 0 && batchDepth === 0) {
          deliver(toDeliver.splice(0));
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
    if (stateBefore.life === "live" && selectorState.life === "disposed") release(next.invalidation);

    if (next.state !== stateBefore || next.notices.length > 0) {
      toDeliver.push({ invalidation: next.invalidation, notices: next.notices });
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

  drain(); // Starts what the initial state asks for.

  return {
    dispatch,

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

    onDomRequest(listener) {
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
