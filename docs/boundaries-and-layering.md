# Boundaries, Types, and Layering

Read this guide before adding or reshaping a module, state slice, public type,
or cross-layer seam (`core` ↔ `selectors` ↔ `shell` ↔ `react` ↔ `data-source`).

## Modules

Model core state around **data-type modules** (OCaml/Elixir ADT style), using
[`open-levels.ts`](../packages/core/src/core/open-levels/open-levels.ts) and
[`listed-rows.ts`](../packages/core/src/core/listed-rows/listed-rows.ts) as
templates:

- **Namespace vs. named export:** A module that owns a data type exports a
  namespace (`OpenLevels`, `DataSync`, `ListedRows`, `NodeTable`). Single-step
  pipeline/projection seams (`transition`, `select`, `invalidatedBy`,
  `noticesOf`) keep flat named exports to avoid `Selectors.select` stutter.
  Stateful/private-field containers like `PersistentMap` stay classes.
- **Single-file layout (the file is its own interface):** No separate signature
  files. Order every module file under `// ===...` section banners so folding
  top-level bodies reveals the full public algebra:
  1. File header comment — what it owns, what it stays ignorant of, and local
     vocabulary
  2. `Types` — primary type first, then supporting exported types
  3. `Constructors` — `create` and empty constants
  4. `Reads` — pure queries
  5. `Updates` — pure transitions returning the next value
  6. `Internal` — private constants, types, and helpers (push >15-line mechanics
     here so public sections stay scannable)
- **Signatures:** Put JSDoc and explicit parameter + return types on every
  exported function. Reads and updates are **subject-first**
  (`OpenLevels.isOpen(openLevels, path)`), use positional parameters rather than
  options bags (except optional config), and drop type-name stutter
  (`OpenLevels.paths`, not `OpenLevels.openLevelPaths`).
- **Entry (`index.ts`) and multi-file directories:**
  ```ts
  import type * as openLevels from "./open-levels";

  export * as OpenLevels from "./open-levels";
  export type OpenLevels = openLevels.OpenLevels;
  export type { LevelsChange } from "./open-levels";
  ```
  `export * as OpenLevels` and `export type OpenLevels` let one name stand for
  both the module functions and the primary type. Always import supporting types
  unqualified (`LevelsChange`, never `OpenLevels.LevelsChange`; enforced by
  TypeScript and `package-boundaries.test.ts`). Because `export * as` exposes
  every export of its target file, put intra-directory helpers in an internal
  file not re-exported by `index.ts` (e.g. `node-storage.ts`), and give two-type
  directories two namespaces (`NodeTable`, `NodeArrangement`).
- **Namespaces are names, never values:** Only call through a namespace
  (`OpenLevels.isOpen(…)`). The build then turns each call into a direct call
  and builds no namespace object. Using the namespace as a value brings back an
  object whose functions are read through getters on every call. That includes
  `export const OpenLevels = openLevels`, destructuring
  (`const { byId } = OpenLevels`), passing it (`f(OpenLevels)`) and
  `Object.keys(OpenLevels)`. To check, run `pnpm checks --built` after
  `pnpm build`: check 14 of `scripts/checks.mjs` reads the build for such an
  object.
- **Public API:** The package entry files (`packages/core/src/index.ts`,
  `packages/core/src/react/index.ts`) do not export namespaces. Each function a
  host may call is exported as a flat name, by one member read:
  `export const rowById = ListedRows.byId;`. A namespace that crosses the
  package boundary would reach a host's build as an object, and its calls would
  not be direct.

## Types, boundaries, and parametricity

Parametricity and data abstraction constrain _opposite_ sides of a boundary.
Choose deliberately which side to constrain:

1. **Parametricity (constrain the implementer):** Keep domain-agnostic utilities
   and containers purely polymorphic—accept only the minimal operations required
   (comparator, selector), with zero domain imports and no runtime inspection
   (`typeof`, `in`, `Object.keys`, `instanceof`) to recover erased types.
2. **Representation independence (constrain the caller):** Hide
   invariant-bearing state, indexes, caches, and swappable storage layouts
   behind their module entry file (never deep-import internals or pierce them
   with `as` casts). Expose only invariant-preserving operations and
   `readonly`/persistent views, and brand distinct domain identities
   (`unique symbol`) so raw primitives cannot be swapped or forged.
3. **Concrete ADTs at seams (avoid the over-abstraction trap):** Keep boundary
   data—commands, transition inputs, declarative effects, effect results,
   change/invalidation records, view snapshots—as plain `readonly` discriminated
   unions and records so callers can `switch` exhaustively and tests can assert
   on values directly without getters or visitor callbacks.

**Signature rules:**

- **Interface segregation:** Demand the narrowest input—a single slice,
  structural subset, or narrow question interface, never a full state tree or
  sibling module's storage.
- **Make illegal states unrepresentable:** Encode state machines as
  discriminated unions rather than coupled booleans or optional fields.
- **Asymptotic honesty:** Never hide `O(n)` scans or collection copies behind
  getters or point-lookup names; make traversal cost explicit in the operation's
  name and contract.

## Layering, state ownership, and cross-layer communication

Decide where state and logic live by _lifecycle, vocabulary, and reason to
change_—never park state in core state "just in case."

- **Split semantic state from operational machinery:** Keep a fact in the **pure
  core** only if deterministic transitions, view projections, domain invariants,
  or effect derivation branch on it. When a feature spans layers, keep only the
  minimal deterministic state machine in the core (e.g., load/save status,
  staleness) and push live handles, clocks, queues, `AbortController`s, retry
  timers, and wire payloads into the shell or data/transport adapters.
- **Key by lifecycle owner & isolate orthogonal axes:** Facts with different
  lifecycles belong in separate, non-importing peer slices keyed by the entity
  that governs them. Coordinate peer slices only at a transition seam or via
  narrow question interfaces.
- **Declare desired work downward; report domain facts upward (_Tell, don't
  ask_):** Upper layers express _what_ work should be active as declarative data
  (such as a keyed set of wanted effects, where removing an entry implicitly
  cancels the work), never imperative step-by-step I/O instructions. Lower
  layers execute that work and translate outcomes back into domain-level facts
  (`fetched`, `changedOutside`, `conflict`, `failed`) rather than leaking raw
  transport errors.
- **Pull complexity downward (deep modules):** Encapsulate each design
  decision—wire format, retry/coalescing policy, cancellation plumbing, row
  layout—inside one module behind a simple interface rather than hoisting
  operational flags upward.
- **Separate by reason to change, not by shape:** Adjacent layers speak distinct
  vocabularies and translate explicitly at the seam; never share one record type
  across a wire DTO, stored node, queued mutation, and UI row merely because
  their fields match today.

**Architectural red flags (stop and redesign):**

- **Interrogation Test fails (_POODR_):** Asking _"Core, what is your HTTP retry
  delay?"_, _"Data adapter, where is the cursor?"_, or _"Path sync, which UI
  panel displays you?"_ violates that module's ubiquitous language.
- **Pass-through state:** A layer stores or threads a field it never branches on
  solely to hand it to another layer.
- **Information leakage (two-layer churn):** Changing one wire format, transport
  protocol, or retry policy forces edits across multiple layers.
- **Ask-then-act / sibling coupling:** Reaching into another module's state to
  decide on its behalf instead of telling the owner or passing a narrow question
  interface.
- **Temporal decomposition:** Scattering one lifecycle's state machine across
  shell flags and core slices merely because steps run in chronological
  sequence.

## Settled seam rulings

Decisions revisited and settled so future changes do not oscillate:

- **Two-step input parsing (`parseEdit` → speculative `draft.endEdit` →
  `parseInput`):** `transition` intentionally ends any open edit on a
  speculative `GridDraft` before running `parseInput`, discarding the draft if
  `parseInput` refuses. Keep this split rather than folding `endEdit` into
  `CheckedInput` and parsing against the pre-edit state: validating against the
  real post-edit state lets `parseInput` check `Cursor.editOf` directly (no
  threaded `isEditKept` flag) and read post-commit cell values (e.g., Tab
  wrapping back onto the same cell) without re-looking up rows in `perform`,
  while immutable state makes rollback free.
- **One `GridChange` log:** Do not split `GridChange` into separate "state diff"
  and "one-shot event" logs. Changes such as `sync` (`load` with `error`) and
  `cursor` feed both `invalidatedBy` and `noticesOf`, so two parallel logs only
  duplicate threading through `GridDraft`, `perform`, and `finalize`.
- **Keep small, non-identical loops inline:** Do not fold 3–5 line ancestor or
  level walks (`isLevelShown`, `relocateCursorFromCollapsedDetails`,
  `relocateCursorFromCollapsedRows`, `rowIdInLevelAtOrAbove`,
  `DataSync.markLevelAndAncestorsStale`, `ListedRows.formatPath`) into a shared
  generic walker in `shared/`. They differ in inclusivity, entity type (`RowId`
  vs. `LevelPath`), and stopping condition; inline loops keep control flow
  obvious without shallow indirection.
