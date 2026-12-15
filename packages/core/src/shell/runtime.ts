// Imperative shell around the pure `transition` function.
//
// `createRuntimeShell` is internal to this directory. `grid-runtime.ts` passes
// the grid's `transition` function into it, and shell tests pass smaller
// transition functions. The returned shell exposes `dispatch`, `read`, `batch`,
// and `dispose` to host code, and exposes `getSnapshot` and `subscribe` to
// renderers such as React's `useSyncExternalStore`.
//
// The shell does not inspect grid concepts such as rows, cells, cursors, or
// writes, so all domain rules stay inside `transition`.
//
// Data flow:
//   Command ─▶ transition(state, input) ─▶ { state, topics, notices, reply }
//                  ▲                           │       │
//                  │ result                    │       ▼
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
//   3. Deliver queued topic invalidations and notices to subscribers.
// Because delivery happens last, any effect that emits a result synchronously
// finishes before listeners run and before `dispatch` returns. Also, because
// delivery runs after `transition` returns, listeners always see complete
// transitions in order and never re-enter `transition` while it is running.
//
// `batch(fn)` defers delivery until the outermost `batch` call finishes. While
// a batch is open, the shell merges queued invalidations with
// `Invalidation.union` so each affected topic notifies its subscribers at most
// once.
//
// Running and cancelling effects:
// The state describes which effects should be running as a persistent map
// (`PMap<string, Effect>`), keyed by a unique string name that changes whenever
// the effect's work changes. After a transition, the shell reads that map with
// `effectsOf` and compares it to the previous map using `PMap.diff`. Because
// `PMap` shares unchanged subtrees, `PMap.diff` only visits entries that were
// added or removed. That keeps effect updates proportional to the number of
// effects that changed, even when many effects are already running. The shell
// starts each added effect and cancels each removed effect. As a result,
// `transition` never emits explicit cancel instructions, because removing an
// effect's key from the state cancels it automatically.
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
// `dispatch` caller to catch a thrown exception. While faulted, the shell keeps
// the last valid state for reads, reports `life: "faulted"` on the `grid`
// topic, notifies `grid` subscribers once, and rejects every command except
// `dispose`.
//
// `dispose` is a command handled by `transition` like any other command. When
// `transition` returns a state whose `life` is no longer `"live"`, the shell
// notifies `grid` subscribers once so renderers can update or unmount, and then
// clears all listeners and cached snapshots.

import { PMap, type RowKey } from "../core/shared";
import {
  Invalidation,
  select,
  topics,
  type SelectableState,
  type Topic,
} from "../selectors";
import { reportListenerError, type ListenerErrorReporter } from "./store/listener-set";
import { createSnapshotStore } from "./store/snapshot-store";

// TEMPORARY (pre-core): `CommandInput`, `ResultInput`, `TransitionOutput`, and
// `TransitionFn` are generic stand-ins until the concrete core exists. Delete
// all four once `core/transition/` exports `GridState`, `Input`, `Transition`, `Made`, and
// `transition()`, `core/requests/` exports `Command` and `Reply`, and
// `core/notices/` exports `Notice`.

/** @deprecated TEMPORARY (pre-core): superseded by `Input` in `core/transition/`. */
export type CommandInput<Command> = {
  readonly kind: "command";
  readonly elapsedMs: number;
  readonly rowKeys: readonly RowKey[];
  readonly command: Command;
};

/** @deprecated TEMPORARY (pre-core): superseded by `Input` in `core/transition/`. */
export type ResultInput<Result> = Result extends unknown ? { readonly kind: "result"; readonly result: Result } : never;

/** @deprecated TEMPORARY (pre-core): superseded by `Transition` in `core/transition/`. */
export type TransitionOutput<State, Reply, Notice = never> = {
  readonly state: State;
  readonly topics: Invalidation;
  readonly notices?: readonly Notice[];
  readonly reply: Reply;
};

/** @deprecated TEMPORARY (pre-core): superseded by concrete `transition()` in `core/transition/`. */
export type TransitionFn<State, Command, Reply, Notice = never, Result = never> = (
  state: State,
  input: CommandInput<Command> | ResultInput<Result>,
) => TransitionOutput<State, Reply, Notice>;

/** The one command the shell knows by name: it issues it, and lets it through after a fault. */
export type DisposeCommand = { readonly do: "dispose" };

/** Outside work that a state names, and how to do it. */
export type EffectRunner<State, Effect, Result> = {
  /** What should be running, each under a name that differs whenever the work does. */
  effectsOf(state: State): PMap<string, Effect>;
  /** Sorts effects into the order to start them. They are cancelled in the opposite order. */
  inStartOrder(a: Effect, b: Effect): number;
  /** Starts one, and returns how to cancel it. It may call `emit` at once or later, and any number of times. */
  start(effect: Effect, emit: (result: Result) => void): () => void;
};

export type RuntimeShellOptions<
  State extends SelectableState,
  Command extends { readonly do: string },
  Reply,
  Notice = never,
  Effect = never,
  Result = never,
> = {
  readonly initialState: State;
  readonly transition: TransitionFn<State, Command | DisposeCommand, Reply, Notice, Result>;
  readonly effects?: EffectRunner<State, Effect, Result>;
  readonly onNotice?: (notice: Notice) => void;
  readonly onListenerError?: ListenerErrorReporter;
  readonly onFault?: (error: unknown) => void;
  readonly onDispose?: () => void;
  /** Monotonic clock in ms; defaults to `() => performance.now()`. */
  readonly now?: () => number;
};

export type RuntimeShell<Command, Reply> = {
  /** Execute a command synchronously through `transition` and deliver updates. */
  dispatch(command: Command | DisposeCommand): Reply;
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
};

type QueuedDelivery<Notice> = {
  readonly topics: Invalidation;
  readonly notices: readonly Notice[];
};

const GRID_INVALIDATION: Invalidation = Invalidation.of(topics.grid());

export function createRuntimeShell<
  State extends SelectableState,
  Command extends { readonly do: string },
  Reply,
  Notice = never,
  Effect = never,
  Result = never,
>(
  options: RuntimeShellOptions<State, Command, Reply, Notice, Effect, Result>,
): RuntimeShell<Command, Reply> {
  const {
    transition,
    effects: effectRunner,
    onNotice,
    onListenerError,
    onFault,
    onDispose,
    now = () => performance.now(),
  } = options;

  const startedAt = now();
  let state: State = options.initialState;
  let isInTransition = false;
  let isDraining = false;
  let isFaulted = false;
  let batchDepth = 0;

  const toDeliver: QueuedDelivery<Notice>[] = [];

  // What the state asked for when it was last looked at, how to cancel each of
  // those, and what they have emitted that `transition` has not been given.
  let runningEffects = PMap.empty<string, Effect>();
  const cancelByName = new Map<string, () => void>();
  let emitted: Result[] = [];

  function selectWithFault<V>(currentState: State, topic: Topic<V>): V {
    const view = select(currentState, topic);
    if (
      isFaulted &&
      topic.t === "grid" &&
      view &&
      typeof view === "object"
    ) {
      return { ...view, life: "faulted" } as V;
    }
    return view;
  }

  const store = createSnapshotStore<State>({
    select: selectWithFault,
    onListenerError,
  });

  function enterFault(error: unknown): void {
    isFaulted = true;
    emitted = [];
    toDeliver.length = 0;
    store.notify(state, GRID_INVALIDATION);
    store.dropUnusedSnapshots();
    onFault?.(error);
  }

  /** The state's life has ended: wake what draws the grid once, then let go of everyone. */
  function release(): void {
    isFaulted = false;
    toDeliver.length = 0;
    store.notify(state, GRID_INVALIDATION);
    store.clear();
    onDispose?.();
  }

  function deliver(batch: readonly QueuedDelivery<Notice>[]): void {
    if (state.life === "live") {
      const merged = Invalidation.union(batch.map((item) => item.topics));
      store.notify(state, merged);
      store.dropUnusedSnapshots();
    }
    if (onNotice) {
      for (const item of batch) {
        for (const notice of item.notices) {
          onNotice(notice);
        }
      }
    }
  }

  /** Cancels and starts effects until those running are those the state asks for. */
  function reconcileEffects({ effectsOf, inStartOrder, start }: EffectRunner<State, Effect, Result>): void {
    const wanted = isFaulted ? PMap.empty<string, Effect>() : effectsOf(state);
    if (wanted === runningEffects) return;
    const { added, removed } = wanted.diff(runningEffects);
    runningEffects = wanted;

    for (const [name] of [...removed].sort(([, a], [, b]) => inStartOrder(b, a))) {
      const cancel = cancelByName.get(name);
      cancelByName.delete(name);
      runHostCode(() => cancel?.());
    }
    for (const [name, effect] of [...added].sort(([, a], [, b]) => inStartOrder(a, b))) {
      runHostCode(() => cancelByName.set(name, start(effect, emit)));
    }
  }

  /** An effect may run the host's code, whose errors are reported and stop nothing. */
  function runHostCode(run: () => void): void {
    try {
      run();
    } catch (error) {
      reportListenerError(error, onListenerError);
    }
  }

  function emit(result: Result): void {
    if (isFaulted) return;
    emitted.push(result);
    drain();
  }

  function drain(): void {
    // Host code that `transition` runs, such as a getter on a row, may emit.
    // Whoever called `transition` drains after it.
    if (isDraining || isInTransition) return;
    isDraining = true;
    try {
      for (;;) {
        if (effectRunner) reconcileEffects(effectRunner);
        if (emitted.length > 0) {
          const results = emitted;
          emitted = [];
          for (const result of results) {
            if (isFaulted) break;
            try {
              advance({ kind: "result", result } as ResultInput<Result>);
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

  function advance(input: CommandInput<Command | DisposeCommand> | ResultInput<Result>): Reply {
    if (isInTransition) {
      throw new Error("Re-entrant dispatch inside transition");
    }
    if (isFaulted && !(input.kind === "command" && input.command.do === "dispose")) {
      throw new Error("The grid has faulted");
    }

    isInTransition = true;
    let nextValue: TransitionOutput<State, Reply, Notice>;
    try {
      nextValue = transition(state, input);
    } catch (error) {
      isInTransition = false;
      enterFault(error);
      throw error;
    }
    isInTransition = false;

    const prevState = state;
    state = nextValue.state;
    if (prevState.life === "live" && state.life !== "live") release();

    const notices = nextValue.notices ?? [];
    if (nextValue.state !== prevState || notices.length > 0) {
      toDeliver.push({ topics: nextValue.topics, notices });
    }
    return nextValue.reply;
  }

  function dispatch(command: Command | DisposeCommand): Reply {
    try {
      return advance({
        kind: "command",
        elapsedMs: Math.max(0, now() - startedAt),
        rowKeys: [],
        command,
      });
    } finally {
      // After a fault too, which cancels what was running.
      drain();
    }
  }

  drain(); // Starts what the initial state asks for.

  return {
    dispatch,

    read(topic) {
      return selectWithFault(state, topic);
    },

    getSnapshot(topic) {
      return store.getSnapshot(state, topic);
    },

    subscribe(topic, listener) {
      if (state.life !== "live") {
        return () => {};
      }
      return store.subscribe(state, topic, listener);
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
      if (state.life === "live") dispatch({ do: "dispose" });
    },
  };
}
