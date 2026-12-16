# Working notes for agents

Keep the lanes distinct:

- `packages/core/src/core` stays framework-agnostic; never import React there.
- `packages/core/src/react` draws core values; put logic in the core.
- Unit/DOM tests are `*.test.ts?(x)`; fast-check suites are `*.fc.test.ts`
  and run through `pnpm test:fc`.
- Browser properties live in `examples/property-fixture/spec`; start them with
  `scripts/property.mjs` (`pnpm property:test`), never by calling Bombadil
  directly, so the build, server and sidecar stay consistent.
- Keep the private `strata:source` export condition in `package.json` and the
  matching `customConditions` in tsconfigs. Dev reads source; publish reads
  `dist/`.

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

* Avoid action at a distance like observers, notifications etc. as much as possible. The only place where a listener mechanism makes sense is for the React components to observe the grid runtime so they can re-render. But there should be no signals/notifications inside in the grid core/runtime.

* The grid core runtime would be a pure fuction with an imperative shell. The pure function would emit side-effects as data (Effects) which the shell will respond to. It should be possible to compute the state transition of the entire grid in a single pure function and it must be testable like that. 

# Vocabulary, naming, and conventions

Treat the codebase's vocabulary as an architectural artifact, not an afterthought. A reader understands a system by building a mental model—a continuous narrative of how concepts relate and how data flows. In cognitive terms, consistent names and regular patterns enable *chunking*: familiar terms collapse complex ideas into single units of thought and keep extraneous cognitive load low. When the same concept appears under different names across modules, or when a naming pattern is overloaded to mean two different things, the reader is forced to translate in working memory and the narrative fractures.

Follow a strict ubiquitous language: one concept, one name across types, functions, files, and comments. Before naming anything new, inspect the surrounding module and related subsystems to see whether the concept or naming convention already exists, and extend it rather than inventing a synonym. Keep grammatical forms and prefixes tied to a single role within a subsystem—do not overload a prefix used for pure value builders to mean dispatch or validation, and do not mix imperative command names with past-tense event or predicate names.

Choose names that are meaning-rich and as concrete as possible while still honoring the right level of abstraction. A good name immediately conveys what a thing *is* or what role it plays in the data flow without requiring insider knowledge of the internals, yet remains general enough not to break as the domain grows. Avoid low-information placeholders (`apply`, `process`, `handle`, `helper`, `manager`, `utils`) that hide intent behind generic words. Name function parameters so they cannot be mistaken for their return values—preferring a verb, predicate (`can*`/`is*`), or clear role noun (`predicate`, `comparator`, `listener`, `on*`), and reserving generic `fn` only for domain-agnostic utilities like `batch`.

Preserve conceptual integrity through structural regularity—scoped to the subsystem you are working in. Before adding a new feature or modifying an existing one, read the neighboring code to identify its established structure and pathway (for example, how inputs enter, where preconditions are checked, how data is transformed, and where outputs are produced—whatever shape fits that subsystem's problem) and follow it rather than carving a one-off shortcut. Equally, do not force a pattern from one subsystem onto another where the problem or data flow is different. Predictable, locally idiomatic structure turns navigation into recognition instead of re-derivation.

# Performance, efficiency, and memory

Evaluate all code you write or modify in this system against the philosophy below. Before finalizing any change, check that it does not introduce unnecessary work, linear scans, redundant allocations, or retained memory that violates these principles.

Efficiency begins with avoiding unnecessary work and unnecessary memory before reaching for any micro-optimizations. Never introduce eager passes that scale with the size of the dataset—such as speculative validation, redundant scans, or upfront computation for data that is not yet visible or open—and never bloat memory with duplicate representations or unbounded bookkeeping. The pure functional core stores each fact once, derives views on demand, and caches only the few derived structures whose recomputation would otherwise scale with every keystroke (displayed rows, each level's data view, the path index, active selections, and the active effects index). State that is no longer live—such as closed levels with no pending writes and cached snapshots with no active listeners—is dropped promptly so long sessions never grow without bound.

On that lean foundation, the cost of any update is kept proportional to what actually changed, not to the total size of the grid. Moving the cursor or editing a single cell should do a small, bounded amount of work whether the grid holds ten rows or a hundred thousand, and whether one detail level is open or a thousand. A pure `transition` updates state using structurally shared persistent maps (`PMap`, which reuse unchanged branches and copy only `log32` nodes per edit) and records what changed as it goes. Because those changes are captured directly, neither the core nor the imperative shell ever has to scan all rows or open levels to figure out what is different; effect reconciliation diffs only the affected entries against the previous state.

Fine-grained notifications in the imperative shell keep rendering work proportional to what is actually on screen. Subscriptions separate structure from content through granular topics (`sequence`, `row`, `cell`), indexed in a prefix trie (`PathTrie`) backed by low-memory listener sets (`ListenerSet`, with a single-listener fast path and `O(1)` unsubscribe). On delivery, invalidation walks only the affected topic prefixes—bounded by the few hundred mounted elements in the viewport rather than the total row count—and compares cached snapshots field by field before waking any subscriber, so unchanged views do zero render work.

Finally, deeper low-level optimizations—such as denser data layouts or replacing remaining linear array copies in the sync kernel—are deliberately deferred rather than paid for upfront in complexity. Each module hides its internal storage behind clean boundaries so those optimizations remain easy to adopt later, guided by concrete benchmarks rather than speculation.

# Tests

I want tests that run the real code path and check behaviour that matters: the major happy paths, the major sad paths, and the most important invariants. For those, I'm fine with an example test overlapping a property spec, because a concrete example is worth having alongside the general rule. Property specs should state a broad rule and check it against the real code over many generated inputs or sequences of operations, using a simple, independent model only as the judge of the right answer, never as the thing being tested. Where logic is a pure function, I want it tested directly: pass in the inputs, then check the result and any effects it returns. I don't want tests that restate literals or data tables from the code, repeat the code's own logic as the expected answer, exercise a parallel implementation or a helper that production code never uses, or pin down trivial details nobody depends on. A test should fail when real behaviour breaks, not merely because someone deliberately edited a value, and I should be able to understand its purpose in plain language without knowing the internals.
