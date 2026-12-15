// Imperative shell around the pure grid core.
//
// Map of this directory:
// - `grid-runtime.ts` — the single public entry point (`createGridRuntime`):
//                  the core's `transition` run by the shell below.
// - `runtime.ts` — the shell itself (`createRuntimeShell`), for any transition:
//                  holds the current state, runs commands through it, delivers
//                  notices, and bridges updates to UI subscribers. Private.
// - `store/`     — private snapshot cache & subscription index used by `runtime`:
//     - `snapshot-store.ts` (caches `select(state, topic)` + shallowEqual gate)
//     - `path-trie.ts`      (prefix-queryable Map for O(affected) coarse scopes)
//     - `listener-set.ts`   (low-memory, error-isolated callback Set)
//
// Dependency direction (one-way, no cycles):
//   grid-runtime ──▶ runtime ──▶ store/snapshot-store ──▶ store/{path-trie, listener-set}

export { createGridRuntime, type CreateGridRuntimeOptions, type GridRuntime } from "./grid-runtime";
// Reports an error the host should hear of without throwing it at anyone.
export { reportListenerError as reportToHost } from "./store/listener-set";
