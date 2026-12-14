// Imperative shell around the pure grid core.
//
// Map of this directory:
// - `runtime.ts` — the single public entry point (`createGridRuntime`): holds
//                  the current state, runs commands through the pure
//                  `transition`, delivers notices, and bridges updates to UI
//                  subscribers.
// - `store/`     — private snapshot cache & subscription index used by `runtime`:
//     - `snapshot-store.ts` (caches `project(state, topic)` + shallowEqual gate)
//     - `path-trie.ts`      (prefix-queryable Map for O(affected) coarse scopes)
//     - `listener-set.ts`   (low-memory, error-isolated callback Set)
//
// Dependency direction (one-way, no cycles):
//   runtime ──▶ store/snapshot-store ──▶ store/{path-trie, listener-set}

export {
  createGridRuntime,
  type CommandInput,
  type GridRuntime,
  type GridRuntimeOptions,
  type TransitionFn,
  type TransitionOutput,
} from "./runtime";
export type { ListenerErrorReporter } from "./store/listener-set";
export type { TopicProjector } from "./store/snapshot-store";
