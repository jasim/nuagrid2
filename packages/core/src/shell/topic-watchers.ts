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
// - Each `Topic` is mapped to a hierarchical path (for example,
//   `["level", levelId, "cell", rowId, colId]`) via `topicPaths` and stored in
//   the `PathTrie` alongside its cached `snapshot` and `ListenerSet`.
// - `getSnapshot(state, topic)` returns the cached projection (computing and
//   caching it on first read). Entries created before any listener subscribes
//   are tracked so `dropUnusedSnapshots()` can remove them after delivery if a
//   render was abandoned before committing.
// - `notify(state, invalidated)` walks only the trie branches named by the
//   update's `InvalidatedTopics`, recomputes those projections, shallow-
//   compares each result with the cached snapshot, and notifies listeners only
//   when a field changed.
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
// - Keeping this separate from `runtime.ts` isolates watcher bookkeeping and
//   topic-path layout from the runtime's command/effect loop.

import type { ColId, RowId } from "../core/shared";
import type {
  InvalidatedTopics,
  LevelId,
  LevelTopicChanges,
  RowTopicChanges,
  Topic,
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
  readonly path: readonly unknown[];
  snapshot: unknown;
  readonly listeners: ListenerSet<[]>;
};

export const topicPaths = {
  grid: () => ["grid"] as const,
  levels: () => ["levels"] as const,
  cursor: () => ["cursor"] as const,

  entireLevel: (level: LevelId) => ["level", level] as const,
  levelMeta: (level: LevelId) => ["level", level, "level"] as const,
  sequence: (level: LevelId) => ["level", level, "sequence"] as const,
  rows: (level: LevelId) => ["level", level, "rows"] as const,
  selection: (level: LevelId) => ["level", level, "selection"] as const,

  everyRow: (level: LevelId) => ["level", level, "row"] as const,
  row: (level: LevelId, row: RowId) => ["level", level, "row", row] as const,
  rowData: (level: LevelId, row: RowId) =>
    ["level", level, "rowData", row] as const,
  everyCell: (level: LevelId) => ["level", level, "cell"] as const,
  everyCellInRow: (level: LevelId, row: RowId) =>
    ["level", level, "cell", row] as const,
  cell: (level: LevelId, row: RowId, col: ColId) =>
    ["level", level, "cell", row, col] as const,
};

export function pathOfTopic(topic: Topic<unknown>): readonly unknown[] {
  switch (topic.t) {
    case "grid":
      return topicPaths.grid();
    case "levels":
      return topicPaths.levels();
    case "cursor":
      return topicPaths.cursor();
    case "level":
      return topicPaths.levelMeta(topic.level);
    case "sequence":
      return topicPaths.sequence(topic.level);
    case "rows":
      return topicPaths.rows(topic.level);
    case "selection":
      return topicPaths.selection(topic.level);
    case "row":
      return topicPaths.row(topic.level, topic.row);
    case "rowData":
      return topicPaths.rowData(topic.level, topic.row);
    case "cell":
      return topicPaths.cell(topic.level, topic.row, topic.col);
  }
}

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

function visitRowScopes(
  level: LevelId,
  row: RowId,
  rowChanges: RowTopicChanges,
  levelChanges: LevelTopicChanges,
  visit: (prefix: readonly unknown[]) => void,
): void {
  if (rowChanges.row && !levelChanges.everyRow) {
    visit(topicPaths.row(level, row));
  }
  if (rowChanges.rowData) {
    visit(topicPaths.rowData(level, row));
  }
  if (levelChanges.everyCell) return;

  if (rowChanges.cells === "all") {
    visit(topicPaths.everyCellInRow(level, row));
  } else {
    for (const col of rowChanges.cells) {
      visit(topicPaths.cell(level, row, col));
    }
  }
}

function visitLevelScopes(
  level: LevelId,
  changes: LevelTopicChanges,
  visit: (prefix: readonly unknown[]) => void,
): void {
  if (changes.all) {
    visit(topicPaths.entireLevel(level));
    return;
  }
  if (changes.level) visit(topicPaths.levelMeta(level));
  if (changes.sequence) visit(topicPaths.sequence(level));
  if (changes.rows) visit(topicPaths.rows(level));
  if (changes.selection) visit(topicPaths.selection(level));
  if (changes.everyRow) visit(topicPaths.everyRow(level));
  if (changes.everyCell) visit(topicPaths.everyCell(level));

  for (const [row, rowChanges] of changes.byRow) {
    visitRowScopes(level, row, rowChanges, changes, visit);
  }
}

export function visitInvalidatedScopes(
  invalidated: InvalidatedTopics,
  visit: (prefix: readonly unknown[]) => void,
): void {
  if (invalidated.grid) visit(topicPaths.grid());
  if (invalidated.levels) visit(topicPaths.levels());
  if (invalidated.cursor) visit(topicPaths.cursor());

  for (const [level, levelChanges] of invalidated.byLevel) {
    visitLevelScopes(level, levelChanges, visit);
  }
}

export function createTopicWatchers<S>({
  project,
  onListenerError,
}: TopicWatchersOptions<S>): TopicWatchers<S> {
  const entries = createPathTrie<WatchedTopic>();
  const unsubscribed = new Set<WatchedTopic>();

  function getOrCreateEntry(state: S, topic: Topic<unknown>): WatchedTopic {
    const path = pathOfTopic(topic);
    let entry = entries.get(path);
    if (!entry) {
      entry = {
        topic,
        path,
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
        if (
          entry.listeners.size() === 0 &&
          entries.get(entry.path) === entry
        ) {
          entries.delete(entry.path);
        }
      };
    },

    notify(state, invalidated) {
      visitInvalidatedScopes(invalidated, (prefix) => {
        entries.visitPrefix(prefix, (entry) => updateEntry(state, entry));
      });
    },

    dropUnusedSnapshots() {
      for (const entry of unsubscribed) {
        if (
          entry.listeners.size() === 0 &&
          entries.get(entry.path) === entry
        ) {
          entries.delete(entry.path);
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
