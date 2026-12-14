// Imperative shell around the pure grid core transition function.
//
// Mental model:
//   Command ─▶ transition(state, cmd) ─▶ { state, invalidated, notices, reply }
//                                            │          │
//                                            ▼          ▼
//                                      project(state, topic)
//                                            │
//                                            ▼
//                                   SnapshotStore (cache + shallowEqual + notify)
//
// Where to use:
// - Instantiated once per grid instance by the host or React wrapper.
// - Exposed to hosts via `dispatch`, `read`, `batch`, `dispose` and to
//   renderers (`useSyncExternalStore`) via `getSnapshot` and `subscribe`.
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
//   and wakes `grid` subscribers once.
//
// Why it is designed this way:
// - Keeps the shell completely agnostic to grid domain rules (law 8): it never
//   branches on rows, cells, cursor, or writes.
// - Separates transition execution from delivery so listeners always observe
//   whole transitions in order without re-entering `transition`.

import type { RowKey } from "../core/shared";
import {
  Invalidation,
  project as defaultProject,
  topics,
  type ProjectableState,
  type Topic,
} from "../projections";
import type { ListenerErrorReporter } from "./store/listener-set";
import {
  createSnapshotStore,
  type TopicProjector,
} from "./store/snapshot-store";

export type CommandInput<Command> = {
  readonly kind: "command";
  readonly elapsedMs: number;
  readonly rowKeys: readonly RowKey[];
  readonly command: Command;
};

export type TransitionOutput<State, Reply, Notice = never> = {
  readonly state: State;
  readonly topics: Invalidation;
  readonly notices?: readonly Notice[];
  readonly reply: Reply;
};

export type TransitionFn<State, Command, Reply, Notice = never> = (
  state: State,
  input: CommandInput<Command>,
) => TransitionOutput<State, Reply, Notice>;

export type GridRuntimeOptions<
  State extends ProjectableState,
  Command,
  Reply,
  Notice = never,
> = {
  readonly initialState: State;
  readonly transition: TransitionFn<State, Command, Reply, Notice>;
  /** Defaults to `projections.project`. */
  readonly project?: TopicProjector<State>;
  readonly onNotice?: (notice: Notice) => void;
  readonly onListenerError?: ListenerErrorReporter;
  readonly onFault?: (error: unknown) => void;
  readonly onDispose?: () => void;
  /** Monotonic clock in ms; defaults to `() => performance.now()`. */
  readonly now?: () => number;
};

export type GridRuntime<Command, Reply> = {
  /** Execute a command synchronously through `transition` and deliver updates. */
  dispatch(command: Command): Reply;
  /** Defer notifications until the outermost `batch` completes. */
  batch(fn: () => void): void;
  /** Release all listeners and cached snapshots. */
  dispose(): void;

  // -- Host queries --
  /** Uncached point-in-time projection of the current state. */
  read<R>(topic: Topic<R>): R;

  // -- Renderer store (`useSyncExternalStore`) --
  /** Cached, referentially stable projection; updates only when a field changes. */
  getSnapshot<R>(topic: Topic<R>): R;
  /** Subscribe to changes on one topic; returns an idempotent unsubscribe function. */
  subscribe<R>(topic: Topic<R>, listener: () => void): () => void;
};

type QueuedDelivery<Notice> = {
  readonly topics: Invalidation;
  readonly notices: readonly Notice[];
};

const FAULT_GRID_INVALIDATION: Invalidation = Invalidation.of(topics.grid());

export function createGridRuntime<
  State extends ProjectableState,
  Command,
  Reply,
  Notice = never,
>(
  options: GridRuntimeOptions<State, Command, Reply, Notice>,
): GridRuntime<Command, Reply> {
  const {
    transition,
    project: baseProject = defaultProject as TopicProjector<State>,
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
  let isDisposed = false;
  let batchDepth = 0;

  const toDeliver: QueuedDelivery<Notice>[] = [];

  function projectWithFault<R>(currentState: State, topic: Topic<R>): R {
    const projected = baseProject(currentState, topic);
    if (
      isFaulted &&
      topic.t === "grid" &&
      projected &&
      typeof projected === "object"
    ) {
      return { ...projected, life: "faulted" } as R;
    }
    return projected;
  }

  const store = createSnapshotStore<State>({
    project: projectWithFault,
    onListenerError,
  });

  function enterFault(error: unknown): void {
    isFaulted = true;
    toDeliver.length = 0;
    store.notify(state, FAULT_GRID_INVALIDATION);
    store.dropUnusedSnapshots();
    onFault?.(error);
  }

  function deliver(batch: readonly QueuedDelivery<Notice>[]): void {
    const ended = isDisposed || state.life !== "live";
    if (!ended) {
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
    if (ended) {
      store.clear();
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

  function advance(input: CommandInput<Command>): Reply {
    if (isInTransition) {
      throw new Error("Re-entrant dispatch inside transition");
    }
    if (isFaulted) {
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

    const notices = made.notices ?? [];
    if (made.state !== prevState || notices.length > 0) {
      toDeliver.push({ topics: made.topics, notices });
    }
    return made.reply;
  }

  return {
    dispatch(command) {
      const reply = advance({
        kind: "command",
        elapsedMs: Math.max(0, now() - startedAt),
        rowKeys: [],
        command,
      });
      drain();
      return reply;
    },

    read(topic) {
      return projectWithFault(state, topic);
    },

    getSnapshot(topic) {
      return store.getSnapshot(state, topic);
    },

    subscribe(topic, listener) {
      if (isDisposed || state.life !== "live") {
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
      if (isDisposed) return;
      isDisposed = true;
      toDeliver.length = 0;
      store.clear();
      onDispose?.();
    },
  };
}
