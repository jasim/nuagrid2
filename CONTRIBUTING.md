# Contributing

## Setup

```sh
corepack enable     # once, so pnpm is the version in packageManager
pnpm install
```

## Commands

Run these from the repository root.

| Command              | What it does                                                                   |
| -------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`           | Builds `@strata/core` in watch mode and serves the plain Vite example with HMR |
| `pnpm build`         | Builds `@strata/core` into `packages/core/dist`                                |
| `pnpm typecheck`     | Type-checks the package, the examples and the property fixture                 |
| `pnpm test`          | Runs every workspace package's `test` script                                   |
| `pnpm test:fc`       | Runs the fast-check property suites                                            |
| `pnpm bench`         | Runs the core's headless benchmark scenarios, as one table (`--json` for JSON) |
| `pnpm example:dev`   | Starts the plain Vite example; it reads the package's source                   |
| `pnpm example:node`  | Runs the Node example, which uses the grid runtime without React               |
| `pnpm example:build` | Builds the package, then the example against `dist/`                           |
| `pnpm example:scale` | Opens a page that draws very large grids and shows what they cost              |
| `pnpm bench:shapes`  | Measures the core at a million rows: flat, wide and nested, with memory        |

To get a feel for how fast the grid is, on your own machine and in your own
browser, follow [docs/measuring.md](docs/measuring.md).

Inside `packages/core`, `pnpm dev`, `pnpm test:watch`, `pnpm typecheck:watch`
and `pnpm build:watch` keep running.

## Package layout and boundaries

- `packages/core/src/core`, `src/selectors` and `src/shell` are
  framework-agnostic (no React, DOM or CSS). `src/package-boundaries.test.ts`
  checks this as text.
- `packages/core/src/react` (and the React views in `src/column-preset`) draws
  projected core values and owns no domain logic.
- `packages/core/testing` holds shared test helpers, and `bench/` holds the
  headless benchmark (`scenarios.ts`). Both have their own tsconfig and are
  type-checked.

## Modules

Model core state around **data-type modules** (OCaml/Elixir ADT style), using
[`open-levels.ts`](packages/core/src/core/open-levels/open-levels.ts) and
[`listed-rows.ts`](packages/core/src/core/listed-rows/listed-rows.ts) as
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

## Source resolution: the `strata:source` condition

Every JavaScript export of `@strata/core` has a private `strata:source` branch
in `package.json`, beside `types` and `default`:

```json
".": {
  "strata:source": "./src/index.ts",
  "types": "./dist/index.d.ts",
  "default": "./dist/index.js"
}
```

The package's own Vite dev server, Vitest, the example's dev server and the
property fixture enable the condition, so they read TypeScript source. A
published consumer resolves `default` and `types` and reads the build.

## Test lanes

Keep the lanes separate:

- `*.test.ts` / `*.test.tsx` — deterministic Vitest tests. DOM tests opt into
  happy-dom with a `// @vitest-environment happy-dom` comment.
- `*.fc.test.ts` — fast-check properties. They run only through `pnpm test:fc`,
  with a larger timeout.
- `spec/` — Bombadil browser properties. Start runs with `scripts/property.mjs`
  so the build, server and sidecar are consistent.

## Property runs

```sh
pnpm property:last-runs
pnpm property:short-vitals
pnpm property:full
pnpm property:test spec/smoke.ts --time-limit 10s
pnpm property:fuzz spec/smoke.ts --time-limit 30s
pnpm property:reproduce traces/NAME.bin
pnpm property:shrink traces/NAME.bin --property PROPERTY
```

Bombadil returns `0` when the run completes, `1` on an error, and `2` when a
property fails. Headless runs use `chrome-headless-shell`, installed into
`examples/property-fixture/.browsers/` on first use. Set `CHROME` to use an
existing executable, or pass `-- --chrome-variant full`.

See [`examples/property-fixture/README.md`](examples/property-fixture/README.md)
for the spec layout.

## Linking a Strata checkout into an app

To work on the package inside another app with hot reload:

1. Depend on the checkout with `link:` in the app's `package.json`:

   ```json
   "dependencies": {
     "@strata/core": "link:../path/to/strata/packages/core",
     "react": "19.2.7",
     "react-dom": "19.2.7"
   }
   ```

2. Enable the source condition in the app's Vite config:

   ```ts
   resolve: {
     conditions: ["strata:source", "module", "browser", "development|production"],
   }
   ```

3. Add `react` and `react-dom` to `resolve.dedupe`, or run
   `pnpm check:duplicates <app-dir>` and follow what it reports.

The duplicate check resolves each shared package from the app and from the real
package directory. Two copies fail unless the app dedupes them.
