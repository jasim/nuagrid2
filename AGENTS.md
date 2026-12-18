# Working notes for agents

Keep the lanes distinct:

- `packages/core/src/core`, `src/selectors`, and `src/shell` stay framework-agnostic (runnable in Node; never import React or CSS). `packages/core/src/package-boundaries.test.ts` enforces the module import matrix and single-entry `index.ts` imports.
- `packages/core/src/react` (and React views in `src/column-preset`) draws projected core values; put domain logic in `src/core`.
- Read `docs/row-ontology.md` before changing row kinds, row capabilities, grouping, tree rows, rollups, or drafts.
- Read "Modules" in `CONTRIBUTING.md` before adding a core module or reshaping one: a module is built around a data type, its file is in one order, and it is called as `OpenLevels.byId(…)`.
- Unit/DOM tests are `*.test.ts?(x)`; fast-check suites are `*.fc.test.ts` and run separately through `pnpm test:fc`.
- Browser properties live in `examples/property-fixture/spec`; run them via `pnpm property:test` (backed by `examples/property-fixture/scripts/property.mjs`), never by calling Bombadil directly, so the build, server, and sidecar stay consistent.
- Keep the private `strata:source` export condition in `package.json` and the matching `customConditions` in tsconfigs. Dev reads source; publish reads `dist/`.

For the live loop:

```sh
pnpm dev    # library build watch + plain Vite example (HMR)
```

Before finishing a change, run:

```sh
pnpm typecheck
pnpm test
pnpm test:fc
pnpm build
```

# Principles

* **No action at a distance:** Avoid internal observers, signal graphs, or event buses. The only listener boundary sits in the outer shell so UI components can observe topic snapshots and re-render—never inside the grid core.
* **Functional core, imperative shell:** The entire grid state machine is a single pure `transition` function over immutable state, directly testable without mocks or I/O. Outside work is derived as declarative desired effects on state, which the shell reconciles and feeds back as domain results.

# Types, boundaries, and parametricity

Parametricity and data abstraction constrain *opposite* sides of a boundary. Choose deliberately which side to constrain:

1. **Parametricity (constrain the implementer):** Keep domain-agnostic utilities and containers purely polymorphic—accept only the minimal operations required (comparator, selector), with zero domain imports and no runtime inspection (`typeof`, `in`, `Object.keys`, `instanceof`) to recover erased types.
2. **Representation independence (constrain the caller):** Hide invariant-bearing state, indexes, caches, and swappable storage layouts behind their module entry file (never deep-import internals or pierce them with `as` casts). Expose only invariant-preserving operations and `readonly`/persistent views, and brand distinct domain identities (`unique symbol`) so raw primitives cannot be swapped or forged.
3. **Concrete ADTs at seams (avoid the over-abstraction trap):** Keep boundary data—commands, transition inputs, declarative effects, effect results, change/invalidation records, view snapshots—as plain `readonly` discriminated unions and records so callers can `switch` exhaustively and tests can assert on values directly without getters or visitor callbacks.

**Signature rules:**

* **Interface segregation:** Demand the narrowest input—a single slice, structural subset, or narrow question interface, never a full state tree or sibling module's storage.
* **Make illegal states unrepresentable:** Encode state machines as discriminated unions rather than coupled booleans or optional fields.
* **Asymptotic honesty:** Never hide `O(n)` scans or collection copies behind getters or point-lookup names; make traversal cost explicit in the operation's name and contract.

# Layering, state ownership, and cross-layer communication

Decide where state and logic live by *lifecycle, vocabulary, and reason to change*—never park state in core state "just in case."

* **Split semantic state from operational machinery:** Keep a fact in the **pure core** only if deterministic transitions, view projections, domain invariants, or effect derivation branch on it. When a feature spans layers, keep only the minimal deterministic state machine in the core (e.g., load/save status, staleness) and push live handles, clocks, queues, `AbortController`s, retry timers, and wire payloads into the shell or data/transport adapters.
* **Key by lifecycle owner & isolate orthogonal axes:** Facts with different lifecycles belong in separate, non-importing peer slices keyed by the entity that governs them (e.g., path-scoped sync/write state outlives a transient open UI view). Coordinate peer slices only at a transition seam or via narrow question interfaces.
* **Declare desired work downward; report domain facts upward (*Tell, don't ask*):** Upper layers express *what* work should be active as declarative data (such as a keyed set of wanted effects, where removing an entry implicitly cancels the work), never imperative step-by-step I/O instructions. Lower layers execute that work and translate outcomes back into domain-level facts (`fetched`, `changedOutside`, `conflict`, `failed`) rather than leaking raw transport errors.
* **Pull complexity downward (deep modules):** Encapsulate each design decision—wire format, retry/coalescing policy, cancellation plumbing, row layout—inside one module behind a simple interface rather than hoisting operational flags upward.
* **Separate by reason to change, not by shape:** Adjacent layers speak distinct vocabularies and translate explicitly at the seam; never share one record type across a wire DTO, stored node, queued mutation, and UI row merely because their fields match today.

**Architectural red flags (stop and redesign):**

* **Interrogation Test fails (*POODR*):** Asking *"Core, what is your HTTP retry delay?"*, *"Data adapter, where is the cursor?"*, or *"Path sync, which UI panel displays you?"* violates that module's ubiquitous language.
* **Pass-through state:** A layer stores or threads a field it never branches on solely to hand it to another layer.
* **Information leakage (two-layer churn):** Changing one wire format, transport protocol, or retry policy forces edits across multiple layers.
* **Ask-then-act / sibling coupling:** Reaching into another module's state to decide on its behalf instead of telling the owner or passing a narrow question interface.
* **Temporal decomposition:** Scattering one lifecycle's state machine across shell flags and core slices merely because steps run in chronological sequence.

# Vocabulary, naming, and conventions

Treat the codebase's vocabulary as an architectural artifact, not an afterthought. A reader understands a system by building a mental model—a continuous narrative of how concepts relate and how data flows. In cognitive terms, consistent names and regular patterns enable *chunking*: familiar terms collapse complex ideas into single units of thought and keep extraneous cognitive load low. When the same concept appears under different names across modules, or when a naming pattern is overloaded to mean two different things, the reader is forced to translate in working memory and the narrative fractures.

Follow a strict ubiquitous language: one concept, one name across types, functions, files, and comments. Before naming anything new, inspect the surrounding module and related subsystems to see whether the concept or naming convention already exists, and extend it rather than inventing a synonym. Keep grammatical forms and prefixes tied to a single role within a subsystem—do not overload a prefix used for pure value builders to mean dispatch or validation, and do not mix imperative command names with past-tense event or predicate names.

Choose names that are meaning-rich and as concrete as possible while still honoring the right level of abstraction. A good name immediately conveys what a thing *is* or what role it plays in the data flow without requiring insider knowledge of the internals, yet remains general enough not to break as the domain grows. Avoid low-information placeholders (`apply`, `process`, `handle`, `helper`, `manager`, `utils`) that hide intent behind generic words. Name function parameters so they cannot be mistaken for their return values—preferring a verb, predicate (`can*`/`is*`), or clear role noun (`predicate`, `comparator`, `listener`, `on*`), and reserving generic names (`fn`, `key`, `value`) for genuinely parametric utilities like `batch`.

Preserve conceptual integrity through structural regularity—scoped to the subsystem you are working in. Before adding a new feature or modifying an existing one, read the neighboring code to identify its established structure and pathway (for example, how inputs enter, where preconditions are checked, how data is transformed, and where outputs are produced—whatever shape fits that subsystem's problem) and follow it rather than carving a one-off shortcut. Equally, do not force a pattern from one subsystem onto another where the problem or data flow is different. Predictable, locally idiomatic structure turns navigation into recognition instead of re-derivation.

# Performance, efficiency, and memory

Before finalizing any change, check that it introduces no unnecessary work, linear scans, redundant allocations, or unbounded retained memory.

Efficiency begins with avoiding unnecessary work and duplicate state before reaching for micro-optimizations. Never add eager passes that scale with dataset size—such as speculative validation, redundant scans, or upfront work for data that is not open or visible. Store each fact once, derive views on demand, and materialize only derived structures whose recomputation on every input would otherwise scale with row or open-level count (such as arranged level rows or active desired effects). Drop dead state promptly—closed levels with no pending work, cached snapshots with no active subscribers—so long sessions remain bounded in memory.

Keep transition cost proportional to *what changed*, never to total grid size. Moving the cursor or editing a cell must do small, bounded work whether the grid holds ten rows or a hundred thousand, and one open detail level or a thousand. Use structurally shared persistent collections (`O(log32 n)` path copies) and capture explicit change records during `transition` so invalidation, notices, and effect reconciliation diff or visit only affected entries rather than scanning all rows or levels.

Keep rendering work proportional to *what is mounted and changed*. Separate structural changes from value changes via granular, non-nesting topics (e.g., row sequence vs. row vs. cell) indexed by prefix so invalidation walks are bounded by mounted viewport subscribers rather than total row count, and compare cached snapshots field by field before waking listeners so unchanged views do zero render work.

Defer low-level layout optimizations—such as denser memory layouts or specialized inner containers—until justified by benchmarks (`pnpm bench`). Hide internal storage behind module boundaries so representations can be swapped locally later without touching callers.

# Tests

I want tests that run the real code path and check behaviour that matters: the major happy paths, the major sad paths, and the most important invariants. For those, I'm fine with an example test overlapping a property spec, because a concrete example is worth having alongside the general rule. Property specs should state a broad rule and check it against the real code over many generated inputs or sequences of operations, using a simple, independent model only as the judge of the right answer, never as the thing being tested. Where logic is a pure function, I want it tested directly: pass in the inputs, then check the result and any effects it returns. Test opaque modules strictly through their public operations (so specs survive representation changes) and assert directly on concrete boundary values rather than peeking into private state. I don't want tests that restate literals or data tables from the code, repeat the code's own logic as the expected answer, exercise a parallel implementation or a helper that production code never uses, or pin down trivial details nobody depends on. A test should fail when real behaviour breaks, not merely because someone deliberately edited a value, and I should be able to understand its purpose in plain language without knowing the internals.
