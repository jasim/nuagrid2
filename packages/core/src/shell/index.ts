// Imperative shell around the pure grid core.
//
// Map of this directory:
// - `grid-runtime.ts` — the single public entry point (`createGridRuntime`):
//                  the core's `transition` run by the shell below.
// - `runtime-shell.ts` — the shell itself (`createRuntimeShell`), for any transition:
//                  holds the current state, runs commands through it, delivers
//                  notices, and bridges updates to UI subscribers. Private.
// - `effect-runners.ts` — the outside work the grid's state asks for: every call of the
//                  host's data source. Private.
// - `store/`     — private snapshot cache & subscription index used by `runtime-shell`:
//     - `snapshot-store.ts` (caches `select(state, topic)` + shallowEquals gate)
//     - `path-trie.ts`      (prefix-queryable Map for O(affected) topic sets)
//     - `listener-set.ts`   (low-memory, error-isolated callback Set)
//
// Dependency direction (one-way, no cycles):
//   grid-runtime ──▶ {effect-runners, runtime-shell} ──▶ store/snapshot-store ──▶ store/{path-trie, listener-set}

export { createGridRuntime, type GridRuntime, type GridRuntimeOptions } from "./grid-runtime";
export type { GridAwaitedReply, GridEvents } from "./runtime-shell";
