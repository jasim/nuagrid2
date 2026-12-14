// Internal snapshot cache and subscription store for mounted UI components.
//
// Background:
// The grid's core computes new immutable states without knowing anything about
// React or mounted components. UI components (such as cells and rows) need two
// things to render efficiently with hooks like React's `useSyncExternalStore`:
// 1. A stable snapshot object (`===`) whose reference stays identical until a
//    projected field actually changes.
// 2. Targeted notifications so only the components affected by an update wake.
//
// Where to use:
// - Private to the shell (`runtime.ts`) to implement `getSnapshot`,
//   `subscribe`, delivery of `Invalidation`, and teardown on `dispose`.
// - Never used inside the pure core state modules.
//
// How it works:
// - Composes two private data structures in this directory: a `PathTrie` (a
//   prefix-queryable Map for O(affected) coarse invalidations) and a
//   `ListenerSet` (a low-memory, error-isolated callback set with a 1-listener
//   fast path).
// - `getSnapshot(state, topic)` returns the cached projection (computing and
//   caching it on first read). Entries created before any listener subscribes
//   are tracked so `dropUnusedSnapshots()` can remove them after delivery if a
//   render was abandoned before committing.
// - `notify(state, invalidation)` walks only the trie prefixes named by
//   `invalidation.scopes`, recomputes those projections, shallow-compares each
//   result with the cached snapshot, and notifies listeners only when a field
//   changed.

import {
  pathOfScope,
  type Invalidation,
  type Topic,
} from "../../projections";
import {
  createListenerSet,
  type ListenerErrorReporter,
  type ListenerSet,
} from "./listener-set";
import { createPathTrie } from "./path-trie";

export type TopicProjector<S> = <P>(state: S, topic: Topic<P>) => P;

export type SnapshotStoreOptions<S> = {
  readonly project: TopicProjector<S>;
  readonly onListenerError?: ListenerErrorReporter;
};

export type SnapshotStore<S> = {
  /** Cached projection for a renderer snapshot (evicted by `dropUnusedSnapshots` if never subscribed). */
  getSnapshot<P>(state: S, topic: Topic<P>): P;
  /** Subscribe to changes on one topic; returns an idempotent unsubscribe function. */
  subscribe<P>(state: S, topic: Topic<P>, listener: () => void): () => void;
  /** Recompute projections in `invalidation` and notify listeners whose projection changed. */
  notify(state: S, invalidation: Invalidation): void;
  /** Drop snapshots cached by `getSnapshot()` that still have no listeners. */
  dropUnusedSnapshots(): void;
  /** Release all listeners and cached snapshots (on dispose). */
  clear(): void;
};

type CachedEntry = {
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

export function createSnapshotStore<S>({
  project,
  onListenerError,
}: SnapshotStoreOptions<S>): SnapshotStore<S> {
  const entries = createPathTrie<CachedEntry>();
  const unsubscribed = new Set<CachedEntry>();

  function getOrCreateEntry(state: S, topic: Topic<unknown>): CachedEntry {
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

  function updateEntry(state: S, entry: CachedEntry): void {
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

    notify(state, invalidation) {
      for (const scope of invalidation.scopes) {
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
