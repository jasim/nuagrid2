// Imperative shell around the pure grid core transition function.
//
// Background:
// The grid core is a pure function `transition(state, input)` that returns the
// next state, the `InvalidatedTopics` affected by the change, outbound notices,
// and a synchronous reply. The shell holds the current state, drives the
// transition/delivery loop, and bridges updates to UI subscribers.
//
// Where to use:
// - Instantiated once per grid instance by the host or React wrapper.
// - Exposed to renderers via `read`, `getSnapshot`, `subscribe`, and `dispatch`.
//
// How it works:
// - Delegates all topic caching, prefix-scoped invalidation, shallow-equality
//   gating, unused-snapshot eviction, and listener error isolation to
//   `createTopicWatchers` (`./topic-watchers.ts`).
// - `dispatch(command)` runs `transition` synchronously so callers (including
//   listeners that dispatch re-entrantly) always get their real `Reply`, then
//   drains queued deliveries in FIFO order.
// - `batch(fn)` defers delivery until the outermost batch completes, merging
//   queued `InvalidatedTopics` via `unionInvalidatedTopics` so each affected
//   topic wakes at most once.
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
  invalidate,
  project as defaultProject,
  topics,
  unionInvalidatedTopics,
  type InvalidatedTopics,
  type ProjectionState,
  type Topic,
} from "../projections";
import type { ListenerErrorReporter } from "./primitives/listener-set";
import { createTopicWatchers, type TopicProjector } from "./topic-watchers";

export type CommandInput<Command> = {
  readonly kind: "command";
  readonly elapsedMs: number;
  readonly rowKeys: readonly RowKey[];
  readonly command: Command;
};

export type TransitionOutput<State, Reply, Notice = never> = {
  readonly state: State;
  readonly topics: InvalidatedTopics;
  readonly notices?: readonly Notice[];
  readonly reply: Reply;
};

export type TransitionFn<State, Command, Reply, Notice = never> = (
  state: State,
  input: CommandInput<Command>,
) => TransitionOutput<State, Reply, Notice>;

export type GridRuntimeOptions<State extends ProjectionState, Command, Reply, Notice = never> = {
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
  dispatch(command: Command): Reply;
  read<R>(topic: Topic<R>): R;
  getSnapshot<R>(topic: Topic<R>): R;
  subscribe<R>(topic: Topic<R>, listener: () => void): () => void;
  batch(fn: () => void): void;
  dispose(): void;
};

type QueuedDelivery<Notice> = {
  readonly topics: InvalidatedTopics;
  readonly notices: readonly Notice[];
};

const FAULT_GRID_INVALIDATION: InvalidatedTopics = invalidate(topics.grid());

export function createGridRuntime<State extends ProjectionState, Command, Reply, Notice = never>(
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
    const reading = baseProject(currentState, topic);
    if (isFaulted && topic.t === "grid" && reading && typeof reading === "object") {
      return { ...reading, life: "faulted" } as R;
    }
    return reading;
  }

  const watchers = createTopicWatchers<State>({
    project: projectWithFault,
    onListenerError,
  });

  function enterFault(error: unknown): void {
    isFaulted = true;
    toDeliver.length = 0;
    watchers.notify(state, FAULT_GRID_INVALIDATION);
    watchers.dropUnusedSnapshots();
    onFault?.(error);
  }

  function deliver(batch: readonly QueuedDelivery<Notice>[]): void {
    const ended = isDisposed || state.life !== "live";
    if (!ended) {
      const merged = unionInvalidatedTopics(batch.map((item) => item.topics));
      watchers.notify(state, merged);
      watchers.dropUnusedSnapshots();
    }
    if (onNotice) {
      for (const item of batch) {
        for (const notice of item.notices) {
          onNotice(notice);
        }
      }
    }
    if (ended) {
      watchers.clear();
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
      return watchers.getSnapshot(state, topic);
    },

    subscribe(topic, listener) {
      if (isDisposed || state.life !== "live") {
        return () => {};
      }
      return watchers.subscribe(state, topic, listener);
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
      watchers.clear();
      onDispose?.();
    },
  };
}
