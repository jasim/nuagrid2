// Tracks mounted UI topic watchers, caches each watcher's last projected
// snapshot, and notifies listeners only when their projection actually changes.
//
// Background:
// The grid's core computes new immutable states without knowing anything about
// React or mounted components. UI components (such as cells and rows) need two
// things to render efficiently with hooks like React's `useSyncExternalStore`:
// 1. A stable snapshot object whose reference stays identical until its data
//    actually changes.
// 2. Targeted notifications so only the components affected by an update wake.
//
// Where to use:
// - Owned by the runtime shell (`runtime.ts`) to implement `getSnapshot`,
//   `subscribe`, delivery of `InvalidatedTopics`, and teardown on `dispose`.
// - Never used inside the pure core state modules.
//
// How it works:
// - Composes two generic primitives from `./primitives/`: a `PathTrie` (a
//   prefix-queryable Map) and a `ListenerSet` (an error-isolated callback Set).
// - Each `Topic` is mapped to its hierarchical path via `pathOfScope` from
//   `../projections` and stored in the `PathTrie` alongside its cached
//   `snapshot` and `ListenerSet`.
// - `getSnapshot(state, topic)` returns the cached projection (computing and
//   caching it on first read). Entries created before any listener subscribes
//   are tracked so `dropUnusedSnapshots()` can remove them after delivery if a
//   render was abandoned before committing.
// - `notify(state, invalidated)` walks only the trie prefixes named by
//   `invalidated.scopes`, recomputes those projections, shallow-compares each
//   result with the cached snapshot, and notifies listeners only when a field
//   changed.
//
// Why it is designed this way:
// - Work scales with what changed, not with how many cells are mounted: a
//   cursor move or cell edit checks only the few matching entries instead of
//   scanning every mounted watcher in the grid.
// - Shallow comparison + per-topic caching gives UI frameworks referential
//   stability even when `project()` constructs a fresh plain object each time.
// - Updating the cached snapshot before notifying listeners means overlapping
//   scopes in `InvalidatedTopics` are harmless: a second visit sees no
//   difference and wakes each listener at most once.
// - Keeping this separate from `runtime.ts` isolates watcher bookkeeping from
//   the runtime's command/effect loop.

import {
  pathOfScope,
  type InvalidatedTopics,
  type Topic,
} from "../projections";
import {
  createListenerSet,
  type ListenerErrorReporter,
  type ListenerSet,
} from "./primitives/listener-set";
import { createPathTrie } from "./primitives/path-trie";

export type TopicProjector<S> = <P>(state: S, topic: Topic<P>) => P;

export type TopicWatchersOptions<S> = {
  readonly project: TopicProjector<S>;
  readonly onListenerError?: ListenerErrorReporter;
};

export type TopicWatchers<S> = {
  /** Cached projection for a renderer snapshot (evicted by `dropUnusedSnapshots` if never subscribed). */
  getSnapshot<P>(state: S, topic: Topic<P>): P;
  /** Subscribe to changes on one topic; returns an idempotent unsubscribe function. */
  subscribe<P>(state: S, topic: Topic<P>, listener: () => void): () => void;
  /** Recompute projections in `invalidated` and notify listeners whose projection changed. */
  notify(state: S, invalidated: InvalidatedTopics): void;
  /** Drop snapshots cached by `getSnapshot()` that still have no listeners. */
  dropUnusedSnapshots(): void;
  /** Release all listeners and cached snapshots (on dispose). */
  clear(): void;
};

type WatchedTopic = {
  readonly topic: Topic<unknown>;
  snapshot: unknown;
  readonly listeners: ListenerSet<[]>;
};

export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    a === null ||
    typeof b !== "object" ||
    b === null
  ) {
    return false;
  }

  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  const keysA = Object.keys(recordA);
  if (keysA.length !== Object.keys(recordB).length) return false;

  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (
      !Object.prototype.hasOwnProperty.call(recordB, key) ||
      !Object.is(recordA[key], recordB[key])
    ) {
      return false;
    }
  }
  return true;
}

export function createTopicWatchers<S>({
  project,
  onListenerError,
}: TopicWatchersOptions<S>): TopicWatchers<S> {
  const entries = createPathTrie<WatchedTopic>();
  const unsubscribed = new Set<WatchedTopic>();

  function getOrCreateEntry(state: S, topic: Topic<unknown>): WatchedTopic {
    const path = pathOfScope(topic);
    let entry = entries.get(path);
    if (!entry) {
      entry = {
        topic,
        snapshot: project(state, topic),
        listeners: createListenerSet(onListenerError),
      };
      entries.set(path, entry);
      unsubscribed.add(entry);
    }
    return entry;
  }

  function updateEntry(state: S, entry: WatchedTopic): void {
    const next = project(state, entry.topic);
    if (!shallowEqual(entry.snapshot, next)) {
      entry.snapshot = next;
      entry.listeners.notify();
    }
  }

  return {
    getSnapshot<P>(state: S, topic: Topic<P>): P {
      return getOrCreateEntry(state, topic).snapshot as P;
    },

    subscribe(state, topic, listener) {
      const entry = getOrCreateEntry(state, topic);
      unsubscribed.delete(entry);
      const unsubscribe = entry.listeners.subscribe(listener);
      return () => {
        unsubscribe();
        if (entry.listeners.size() === 0) {
          const path = pathOfScope(entry.topic);
          if (entries.get(path) === entry) {
            entries.delete(path);
          }
        }
      };
    },

    notify(state, invalidated) {
      for (const scope of invalidated.scopes) {
        entries.visitPrefix(pathOfScope(scope), (entry) =>
          updateEntry(state, entry),
        );
      }
    },

    dropUnusedSnapshots() {
      for (const entry of unsubscribed) {
        if (entry.listeners.size() === 0) {
          const path = pathOfScope(entry.topic);
          if (entries.get(path) === entry) {
            entries.delete(path);
          }
        }
      }
      unsubscribed.clear();
    },

    clear() {
      entries.visitPrefix([], (entry) => entry.listeners.clear());
      entries.clear();
      unsubscribed.clear();
    },
  };
}
