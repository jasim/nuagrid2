# Nuagrid2

A hierarchical React data grid built around a **functional core and an
imperative shell**.

## Architecture

The entire grid runtime is one pure function over one immutable state value
(`GridState`), surrounded by a small imperative shell that runs I/O and wakes
React subscribers:

```
 host, renderer ── command ───────────────▶ transition ──▶ state ──▶ invalidation, notices ──▶ listeners
                                                ▲            │
 running effects ── result ─────────────────────┘            │
      ▲                                                      │
      └──────── start and cancel to match state.effects ◀────┘
```

- **Pure core, zero internal observers.** No signal graphs, internal event
  buses, or action at a distance. Every state transition is computed
  deterministically by `transition(state, input)` and can be tested directly as
  a pure function.
- **Effects as data (reconciled desired state).** The state records facts (e.g.
  a fetch or commit is in flight) and a pure function derives the active
  `effects` list. The shell starts and cancels real work so running effects
  always match `state.effects`; each effect emits a `result` as the next input.
- **Fine-grained readings.** Instead of reactive nodes inside the core,
  `transition` returns an `invalidation`, the topics (level, row sequence, row,
  cell) whose views may have changed, and `notices`. The shell computes
  snapshots via `read(state, topic)` and notifies only the React subscribers
  whose reading changed. Subscriptions do not nest, so a subscriber to a level
  is not notified when one of its cells changes.
- **Hierarchical by design.** Root and nested detail levels (e.g. orders → line
  items), tree rows, groups, rollups, footers, and draft rows share one identity
  model (`LevelPath`, `RowKey`, `RowId`, `ColId`).

### Core modules

The core is small modules joined by `transition`:

- **State modules** own one part of `GridState` each, and never import each
  other:
  - **Open levels** — which levels are open, the query and the page that each
    asks for, and the schema they follow.
  - **Listed rows** — the rows of each open level, their order, and the unsaved
    writes laid over them.
  - **Data sync** — which fetches and saves are out, which levels are stale, and
    every unsaved write.
  - **Cursor** — the cell or row the cursor is on, the open cell editor, and the
    column it was last on in each level.
- **Read-only modules** own no state. They read the state, and the list of
  changes an input made:
  - **Requests** — what a command or a key asks for, and whether the grid can do
    it.
  - **Movement** — where a key takes the cursor.
  - **Effects** — the outside work a state asks for, such as a fetch.
  - **Selectors** — the view of each topic, and which topics a change touches.
  - **Notices** — what to tell the host, such as a load that failed.

`transition` checks an input, applies it by calling the state modules, and
finishes by finding the effects, topics and notices that follow from what
changed. `package-boundaries.test.ts` checks who may import whom.
[DESIGN.md](DESIGN.md) follows one input through all of this and states the laws
that hold.

## Workspace layout

| Path                                                       | What it is                                                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`packages/core/`](packages/core/)                         | `@nuagrid2/core`: `src/core` (framework-agnostic, no React), `src/react` (renderer), `src/column-preset` (column helpers, formatters, cells, editors), and Nuagrid stylesheets |
| [`examples/plain-vite/`](examples/plain-vite/)             | A plain Vite + React example app (not published)                                                                                                                               |
| [`examples/node/`](examples/node/)                         | A Node script that uses the grid runtime without React (not published)                                                                                                         |
| [`examples/property-fixture/`](examples/property-fixture/) | The Bombadil browser-property page and spec (not published)                                                                                                                    |

## Working on Nuagrid2

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the commands, the test lanes
and how to link a checkout into an app. To see how fast the grid is on your own
machine, follow [docs/measuring.md](docs/measuring.md).

## Licence

MIT. See [LICENSE](LICENSE).
