// Imperative shell around the pure grid core.
//
// Map of this directory:
// - `grid-runtime.ts` — the single public entry point (`createGridRuntime`):
//                  the core's `transition` run by the shell below.
// - `runtime.ts` — the shell itself (`createRuntimeShell`), for any transition:
//                  holds the current state, runs commands through it, delivers
//                  notices, and bridges updates to UI subscribers. Private.
// - `effects.ts` — the outside work the grid's state asks for: every call of the
//                  host's data source. Private.
// - `store/`     — private snapshot cache & subscription index used by `runtime`:
//     - `snapshot-store.ts` (caches `select(state, topic)` + shallowEqual gate)
//     - `path-trie.ts`      (prefix-queryable Map for O(affected) coarse scopes)
//     - `listener-set.ts`   (low-memory, error-isolated callback Set)
//
// Dependency direction (one-way, no cycles):
//   grid-runtime ──▶ {effects, runtime} ──▶ store/snapshot-store ──▶ store/{path-trie, listener-set}

export { createGridRuntime, type CreateGridRuntimeOptions, type GridRuntime } from "./grid-runtime";
