// Imperative shell around the pure grid core transition function.
//
// Mental model:
//   Command ─▶ transition(state, cmd) ─▶ { state, topics, notices, reply }
//                                            │       │
//                                            ▼       ▼
//                                      select(state, topic)
//                                            │
//                                            ▼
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
//   drains queued deliveries in FIFO order.
// - `batch(fn)` defers delivery until the outermost batch completes, merging
//   queued invalidations via `Invalidation.union` so each affected topic wakes
//   at most once.
// - If `transition` throws, the runtime enters a faulted state, preserves the
//   last valid state for reads, reports `life: "faulted"` on the `grid` topic,
//   and wakes `grid` subscribers once. Only `dispose` is still accepted.
// - `dispose` is a command like any other. When `transition` returns a state
//   whose `life` has ended, the shell wakes `grid` subscribers once, so what is
//   on the page goes, and then releases every listener and snapshot.
//
// Why it is designed this way:
// - Keeps the shell completely agnostic to grid domain rules (law 8): it never
//   branches on rows, cells, cursor, or writes.
// - Separates transition execution from delivery so listeners always observe
//   whole transitions in order without re-entering `transition`.

import type { RowKey } from "../core/shared";
import {
  Invalidation,
  select,
  topics,
  type SelectableState,
  type Topic,
} from "../selectors";
import type { ListenerErrorReporter } from "./store/listener-set";
import { createSnapshotStore } from "./store/snapshot-store";

// TEMPORARY (pre-core): `CommandInput`, `TransitionOutput`, and `TransitionFn`
// are generic stand-ins until the concrete core exists. Delete all three once
// `core/transition/` exports `GridState`, `Input`, `Transition`, `Made`, and
// `transition()`, `core/requests/` exports `Command` and `Reply`, and
// `core/notices/` exports `Notice`.

/** @deprecated TEMPORARY (pre-core): superseded by `Input` in `core/transition/`. */
export type CommandInput<Command> = {
  readonly kind: "command";
  readonly elapsedMs: number;
  readonly rowKeys: readonly RowKey[];
  readonly command: Command;
};

/** @deprecated TEMPORARY (pre-core): superseded by `Transition` in `core/transition/`. */
export type TransitionOutput<State, Reply, Notice = never> = {
  readonly state: State;
  readonly topics: Invalidation;
  readonly notices?: readonly Notice[];
  readonly reply: Reply;
};

/** @deprecated TEMPORARY (pre-core): superseded by concrete `transition()` in `core/transition/`. */
export type TransitionFn<State, Command, Reply, Notice = never> = (
  state: State,
  input: CommandInput<Command>,
) => TransitionOutput<State, Reply, Notice>;

/** The one command the shell knows by name: it issues it, and lets it through after a fault. */
export type DisposeCommand = { readonly do: "dispose" };

export type RuntimeShellOptions<
  State extends SelectableState,
  Command extends { readonly do: string },
  Reply,
  Notice = never,
> = {
  readonly initialState: State;
  readonly transition: TransitionFn<State, Command | DisposeCommand, Reply, Notice>;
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
>(
  options: RuntimeShellOptions<State, Command, Reply, Notice>,
): RuntimeShell<Command, Reply> {
  const {
    transition,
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

  function drain(): void {
    if (isDraining) return;
    isDraining = true;
    try {
      while (toDeliver.length > 0 && batchDepth === 0) {
        const pending = toDeliver.splice(0);
        deliver(pending);
      }
    } finally {
      isDraining = false;
    }
  }

  function advance(input: CommandInput<Command | DisposeCommand>): Reply {
    if (isInTransition) {
      throw new Error("Re-entrant dispatch inside transition");
    }
    if (isFaulted && input.command.do !== "dispose") {
      throw new Error("The grid has faulted");
    }

    isInTransition = true;
    let made: TransitionOutput<State, Reply, Notice>;
    try {
      made = transition(state, input);
    } catch (error) {
      isInTransition = false;
      enterFault(error);
      throw error;
    }
    isInTransition = false;

    const prevState = state;
    state = made.state;
    if (prevState.life === "live" && state.life !== "live") release();

    const notices = made.notices ?? [];
    if (made.state !== prevState || notices.length > 0) {
      toDeliver.push({ topics: made.topics, notices });
    }
    return made.reply;
  }

  function dispatch(command: Command | DisposeCommand): Reply {
    const reply = advance({
      kind: "command",
      elapsedMs: Math.max(0, now() - startedAt),
      rowKeys: [],
      command,
    });
    drain();
    return reply;
  }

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
