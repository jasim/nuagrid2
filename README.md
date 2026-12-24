# Strata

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
  - **Levels** — which levels are open, whether the data source has given each
    one, and which rows show their detail levels.
  - **Level rows** — the rows each level displays, and their order.
  - **Data sync** — which fetches are out, and where each level's rows stand.
  - **Cursor** — the cell or row the cursor is on, and the column it was last on
    in each level.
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

## Workspace layout

| Path                                                       | What it is                                                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/core/`](packages/core/)                         | `@strata/core`: `src/core` (framework-agnostic, no React), `src/react` (renderer), `src/column-preset` (column helpers, formatters, cells, editors), and Nuagrid stylesheets |
| [`examples/plain-vite/`](examples/plain-vite/)             | A plain Vite + React example app (not published)                                                                                                                             |
| [`examples/node/`](examples/node/)                         | A Node script that uses the grid runtime without React (not published)                                                                                                       |
| [`examples/property-fixture/`](examples/property-fixture/) | The Bombadil browser-property page and spec (not published)                                                                                                                  |

## Setup

Use the Node and pnpm versions named in the root `package.json` (`engines.node`,
`packageManager`):

```sh
corepack enable
pnpm install
```

## Commands

Run these from the repository root.

| Command                                        | What it does                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`                                     | Builds `@strata/core` in watch mode and serves the plain Vite example with HMR |
| `pnpm build`                                   | Builds `@strata/core` into `packages/core/dist`                                |
| `pnpm typecheck`                               | Type-checks the package, the examples and the property fixture (spec too)      |
| `pnpm test`                                    | Runs every workspace package's `test` script (the core's Vitest suites)        |
| `pnpm test:fc`                                 | Runs the fast-check suites (`src/**/*.fc.test.ts`)                             |
| `pnpm bench`                                   | Runs the core's headless benchmark scenarios, as one table (`--json` for JSON) |
| `pnpm example:dev`                             | Starts only the plain Vite example against `packages/core/src`                 |
| `pnpm example:node`                            | Runs the Node example, which uses the grid runtime without React               |
| `pnpm example:build`                           | Builds the package, then the example against `dist/`                           |
| `pnpm example:scale`                           | Opens a page that draws very large grids and shows what they cost              |
| `pnpm bench:shapes`                            | Measures the core at a million rows: flat, wide and nested, with memory        |
| `pnpm property:test spec/smoke.ts`             | Builds and serves the property page, then runs Bombadil                        |
| `pnpm property:fuzz spec/smoke.ts`             | Runs Bombadil's fuzzer                                                         |
| `pnpm property:reproduce <trace>`              | Replays a recorded trace                                                       |
| `pnpm property:shrink <trace> --property NAME` | Shrinks a failing trace                                                        |
| `pnpm property:inspect <trace>`                | Opens a trace in Bombadil's viewer                                             |
| `pnpm check:duplicates <app-dir>`              | Checks that an app and `@strata/core` share React and React DOM                |
| `pnpm changeset`                               | Creates a changeset                                                            |

To get a feel for how fast the grid is, on your own machine and in your own
browser, follow [docs/measuring.md](docs/measuring.md).

Inside `packages/core`, `pnpm dev`, `pnpm test:watch`, `pnpm typecheck:watch`
and `pnpm build:watch` keep running.

## The `strata:source` condition

Every JavaScript export of `@strata/core` has a private source branch in
`package.json`:

```json
".": {
  "strata:source": "./src/index.ts",
  "types": "./dist/index.d.ts",
  "default": "./dist/index.js"
}
```

An app that installs the package from npm uses `default` and `types`, which
point at the build. A tool that enables the custom condition `strata:source`
reads TypeScript source instead, so edits show up without a package build. The
package's own Vite dev server and tests, the plain Vite example's dev server and
type check, and the property fixture enable it.

## Test lanes

| Lane               | Where                                | What it covers                                                   |
| ------------------ | ------------------------------------ | ---------------------------------------------------------------- |
| Unit and DOM       | `packages/core/src/**/*.test.ts?(x)` | Vitest; DOM tests opt in with `// @vitest-environment happy-dom` |
| `fc`               | `packages/core/src/**/*.fc.test.ts`  | fast-check properties; run with `pnpm test:fc`                   |
| Browser properties | `examples/property-fixture/spec/`    | Bombadil over a real Chrome page                                 |

## Licence

MIT. See [LICENSE](LICENSE).
