// Imperative shell around the pure grid core transition function.
//
// Mental model:
//   Command ─▶ transition(state, input) ─▶ { state, topics, notices, reply }
//                  ▲                           │       │
//                  │ result                    │       ▼
//                  │                           │   select(state, topic)
//   running effects ◀── start and cancel to ───┘       │
//                       match the state's effects      ▼
//                                   SnapshotStore (cache + shallowEqual + notify)
//
// Where to use:
// - `createRuntimeShell` is private to this directory: `grid-runtime.ts` runs
//   the grid's own `transition` in it, and the shell's tests run small ones.
// - What it returns is exposed to hosts via `dispatch`, `read`, `batch`,
//   `dispose` and to renderers (`useSyncExternalStore`) via `getSnapshot` and
//   `subscribe`.
//
// How it works:
// - Delegates snapshot caching, prefix-scoped invalidation, shallow-equality
//   gating, unused-snapshot eviction, and listener error isolation to
//   `createSnapshotStore` (`./store/snapshot-store.ts`).
// - `dispatch(command)` runs `transition` synchronously so callers (including
//   listeners that dispatch re-entrantly) always get their real `Reply`, then
//   drains: one loop that, in this order, makes the running effects match the
//   state, runs the results they emitted through `transition`, and delivers.
//   An effect that emits at once is therefore finished before any listener is
//   told, and before the call that caused it returns.
// - An effect is named by the state. `PMap.diff` finds the names that came and
//   went since the last look, so the cost is what changed and not what runs.
//   Nobody asks for a cancel: an effect the state no longer names is cancelled.
// - `batch(fn)` defers delivery until the outermost batch completes, merging
//   queued invalidations via `Invalidation.union` so each affected topic wakes
//   at most once.
// - If `transition` throws, the runtime enters a faulted state, preserves the
//   last valid state for reads, reports `life: "faulted"` on the `grid` topic,
//   and wakes `grid` subscribers once. It cancels every effect. Only `dispose`
//   is still accepted. `onFault` is told, since the input may be a result,
//   which has no caller to throw to.
// - `dispose` is a command like any other. When `transition` returns a state
//   whose `life` has ended, the shell wakes `grid` subscribers once, so what is
//   on the page goes, and then releases every listener and snapshot.
//
// Why it is designed this way:
// - Keeps the shell completely agnostic to grid domain rules (law 8): it never
//   branches on rows, cells, cursor, or writes.
// - Separates transition execution from delivery so listeners always observe
//   whole transitions in order without re-entering `transition`.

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
