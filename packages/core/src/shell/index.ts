// Imperative shell around the pure grid core.
//
// Map of this directory:
// - `runtime.ts`        — holds the current `GridState`, runs commands through
//                         the pure `transition`, executes effects and notices,
//                         and drives update delivery.
// - `topic-watchers.ts` — tracks mounted UI topic watchers (`useSyncExternalStore`):
//                         maps `Topic` and `InvalidatedTopics` to paths, caches
//                         each topic's last projection, shallow-compares on
//                         update, and wakes only watchers whose projection changed.
// - `primitives/`       — grid-agnostic data structures used by the shell:
//     - `path-trie.ts`    (prefix-queryable Map for hierarchical paths)
//     - `listener-set.ts` (error-isolated callback Set with turn snapshots)
//
// Dependency direction (one-way, no cycles):
//   runtime ──▶ topic-watchers ──▶ primitives/{path-trie, listener-set}

export {
  createGridRuntime,
  type CommandInput,
  type GridRuntime,
  type GridRuntimeOptions,
  type TransitionFn,
  type TransitionOutput,
} from "./runtime";
export {
  createTopicWatchers,
  shallowEqual,
  type TopicProjector,
  type TopicWatchers,
  type TopicWatchersOptions,
} from "./topic-watchers";
export {
  createListenerSet,
  reportListenerError,
  type ListenerErrorReporter,
  type ListenerSet,
} from "./primitives/listener-set";
export { createPathTrie, type PathTrie } from "./primitives/path-trie";
