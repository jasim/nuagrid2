# Principles

- **Functional core, imperative shell:** The entire grid state machine is a
  single pure `transition` function over immutable state, directly testable
  without mocks or I/O. Outside work is derived as declarative desired effects
  on state, which the shell reconciles and feeds back as domain results.
- **No action at a distance:** Avoid internal observers, signal graphs, or event
  buses. The only listener boundary sits in the outer shell so UI components can
  observe topic snapshots and re-render—never inside the grid core.
- **Distinct lanes:**
  - `packages/core/src/core`, `src/selectors`, and `src/shell` stay
    framework-agnostic (runnable in Node; never import React or CSS).
    `packages/core/src/package-boundaries.test.ts` enforces the module import
    matrix and single-entry `index.ts` imports.
  - `packages/core/src/react` (and React views in `src/column-preset`) draws
    projected core values; put domain logic in `src/core`.
  - `packages/core/testing` holds shared test helpers, and `packages/core/bench`
    the headless benchmarks. Each has its own tsconfig and is type-checked.
  - Keep the private `nuagrid2:source` export condition in `package.json` and
    the matching `customConditions` in tsconfigs. Dev reads source; publish
    reads `dist/`.

# Keeping the design small

Prefer the simplest rule that is correct. Before adding state, a rule, or a
timer, ask: would a user notice without it? Before inferring a fact, ask: does
this layer or its upstream source actually know the answer? If not, leave it
out—or where the user must know, surface the uncertainty plainly. "The old grid
did it" is not a reason to keep anything.

- **Decide only from owned or supplied facts:** Act only on facts a module owns
  or was explicitly handed. Never add heuristics, probes, or multi-step
  workflows to infer a fact an upstream boundary did not report; represent
  unknown or unsupported states explicitly.
- **Strengthen invariants instead of patching symptoms:** When rare
  cases—especially under property tests—keep demanding new flags, indices,
  commands, or exception branches, treat rule growth as proof that the
  underlying invariant permits too many states. Tighten the invariant so those
  states cannot arise, even if the system then offers less. If a specification
  mandates the feature causing the blow-up, stop adding rules and surface the
  trade-off to the user.
- **One owner per fact:** Every fact has a single authoritative home—not only
  across slices in `GridState`, but across core, data source, renderer, and
  host. Other parties pass it in or read from the owner; never keep mirror
  copies held in agreement by synchronization or echo-suppression protocols. See
  `docs/performance.md` ("Store each fact once").
- **One representation and one pathway per job:** Within any contract or state
  slice, support one canonical representation and one transition pathway for a
  responsibility. Parallel mechanisms multiply interaction states; rare bugs
  live in their intersections.
- **Timers pace visibility, never correctness:** A timer may coalesce work or
  control how soon stale derived state refreshes, never whether the state
  machine settles to a truthful, valid state. Dropping or arbitrarily delaying
  any timer must leave all invariants intact.
- **What simple may cost:** Simplicity may cost latency on derived updates or
  asking the user to act on a rare failure. It must never silently discard user
  input, let older events overwrite newer state, or present uncertain state as
  confirmed truth.

# Skill tree: read before changing an area

Read the matching guide in full before designing or editing in that area:

- **Data sources, fetching, paging/parts, commits, pending writes, or refresh**
  (`data-source`, `data-sync`, or sync paths in `listed-rows`, `open-levels`,
  `effects`, `transition`, `shell`) → read `docs/data-sources.md`. Absorb server
  timing, races, re-keying, and throws deterministically via effect tickets,
  `PendingWrites`, stored-row writes + `userEditsSavedDuringFetch`, and explicit
  `unclear` states; never guess unconfirmed outcomes or synthesize missing
  server queries.
- **Row kinds, row capabilities, variants, grouping, tree rows, rollups, or
  drafts** → read `docs/row-ontology.md`. Branch on row capabilities, never on
  domain variants or ad-hoc per-feature row flags.
- **Adding or reshaping a module, state slice, public type, or cross-layer
  seam** → read `docs/boundaries-and-layering.md`. Build core modules around a
  data type in canonical section order (`OpenLevels.isOpen(…)`), keep containers
  parametric, hide module storage behind invariant-preserving operations, use
  plain `readonly` discriminated unions at seams, isolate non-importing peer
  slices by lifecycle owner, and keep live handles, clocks, timers, and wire
  DTOs out of the pure core.
- **State storage, transition hot paths, change tracking, invalidation, or topic
  subscriptions** → read `docs/performance.md`. Store each fact once, drop dead
  state when its owner ends, keep transitions proportional to _what changed_
  (`O(log32 n)` persistent collections + explicit change records, never
  `O(rows)` or `O(open levels)` scans), and keep rendering proportional to _what
  is mounted and changed_ via non-nesting topics.
- **Naming or renaming anything** (types, functions, fields, tags, modules,
  files, or words in comments) → read `docs/naming.md`.

# Vocabulary, naming, and conventions

> _"Language shapes the way we think, and determines what we can think about."_
> — Benjamin Lee Whorf
>
> _"The limits of my language mean the limits of my world."_ — Ludwig
> Wittgenstein

Treat the codebase's vocabulary as an architectural artifact, not an
afterthought: the names we choose determine which distinctions the design can
express and which invariants we can state cleanly. A reader understands a system
by building a mental model—a continuous narrative of how concepts relate and how
data flows. In cognitive terms, consistent names and regular patterns enable
_chunking_: familiar terms collapse complex ideas into single units of thought
and keep extraneous cognitive load low. When the same concept appears under
different names across modules, or when a naming pattern is overloaded to mean
two different things, the reader is forced to translate in working memory and
the narrative fractures.

Follow a strict ubiquitous language: one concept, one name across types,
functions, files, and comments. Before naming anything new, inspect the
surrounding module and related subsystems to see whether the concept or naming
convention already exists, and extend it rather than inventing a synonym. Keep
grammatical forms and prefixes tied to a single role within a subsystem—do not
overload a prefix used for pure value builders to mean dispatch or validation,
and do not mix imperative command names with past-tense event or predicate
names.

A function's name says what it does, to what, and (where a person or an outside
party caused the change) whose change it is: `putUserEditInNodes`, not
`withUserEdit`. Never start a function's name with `with` or `without`.

Choose names that are meaning-rich and as concrete as possible while still
honoring the right level of abstraction. A good name immediately conveys what a
thing _is_ or what role it plays in the data flow without requiring insider
knowledge of the internals, yet remains general enough not to break as the
domain grows. Avoid low-information placeholders (`apply`, `process`, `handle`,
`helper`, `manager`, `utils`) that hide intent behind generic words. Name
function parameters so they cannot be mistaken for their return
values—preferring a verb, predicate (`can*`/`is*`), or clear role noun
(`predicate`, `comparator`, `listener`, `on*`), and reserving generic names
(`fn`, `key`, `value`) for genuinely parametric utilities like `batch`.

Preserve conceptual integrity through structural regularity—scoped to the
subsystem you are working in. Before adding a new feature or modifying an
existing one, read the neighboring code to identify its established structure
and pathway (for example, how inputs enter, where preconditions are checked, how
data is transformed, and where outputs are produced—whatever shape fits that
subsystem's problem) and follow it rather than carving a one-off shortcut.
Equally, do not force a pattern from one subsystem onto another where the
problem or data flow is different. Predictable, locally idiomatic structure
turns navigation into recognition instead of re-derivation.

# Tests and verification

I want tests that run the real code path and check behaviour that matters: the
major happy paths, the major sad paths, and the most important invariants. For
those, I'm fine with an example test overlapping a property spec, because a
concrete example is worth having alongside the general rule. Property specs
should state a broad rule and check it against the real code over many generated
inputs or sequences of operations, using a simple, independent model only as the
judge of the right answer, never as the thing being tested. Where logic is a
pure function, I want it tested directly: pass in the inputs, then check the
result and any effects it returns. Test opaque modules strictly through their
public operations (so specs survive representation changes) and assert directly
on concrete boundary values rather than peeking into private state. I don't want
tests that restate literals or data tables from the code, repeat the code's own
logic as the expected answer, exercise a parallel implementation or a helper
that production code never uses, or pin down trivial details nobody depends on.
A test should fail when real behaviour breaks, not merely because someone
deliberately edited a value, and I should be able to understand its purpose in
plain language without knowing the internals.

There are two kinds of tests:

- **Fast, run before finishing every change:** `pnpm typecheck`, `pnpm test`
  (unit and DOM tests, `*.test.ts?(x)`) and `pnpm build`.
- **Slow, run only sparingly:** `pnpm test:fc` (fast-check suites,
  `*.fc.test.ts`) takes multiple minutes, and full browser property testing
  (`pnpm property:full`) takes half an hour or more.

Do not run the slow tests in the course of a change, nor to finish one. Run them
once after several large arcs of changes, or when the user asks. Only a change
to a slow test itself needs a run at once, and then of that test alone.

Browser properties live in `examples/property-fixture/spec`:

- Run them via `pnpm property:test` (backed by
  `examples/property-fixture/scripts/property.mjs`), never by calling Bombadil
  directly, so the build, server, and sidecar stay consistent.
- First see `pnpm property:last-runs`, which says when each kind last ran, at
  which commit, and how many commits ago; if little has landed since, do not
  run.
- `pnpm property:short-vitals` (about four minutes) comes first, and
  `pnpm property:full` is rarer still. Both burn much CPU and many tokens and
  run two specs at a time; start nothing else heavy beside them.

To measure speed or memory, or to tell the user how to see it for themselves,
use the commands in `docs/measuring.md`.

For the live loop: `pnpm dev` (library build watch + plain Vite example with
HMR).
