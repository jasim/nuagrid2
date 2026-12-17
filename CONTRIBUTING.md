# Contributing

## Setup

```sh
corepack enable     # once, so pnpm is the version in packageManager
pnpm install
```

## Commands

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `pnpm dev` | Builds `@strata/core` in watch mode and serves the plain Vite example with HMR |
| `pnpm build` | Builds `@strata/core` into `packages/core/dist` |
| `pnpm typecheck` | Type-checks the package, the examples and the property fixture |
| `pnpm test` | Runs every workspace package's `test` script |
| `pnpm test:fc` | Runs the fast-check property suites |
| `pnpm bench` | Runs the core's headless benchmark stub |
| `pnpm example:dev` | Starts the plain Vite example; it reads the package's source |
| `pnpm example:node` | Runs the Node example, which uses the grid runtime without React |
| `pnpm example:build` | Builds the package, then the example against `dist/` |

Inside `packages/core`, `pnpm dev`, `pnpm test:watch`, `pnpm typecheck:watch`
and `pnpm build:watch` keep running.

## Package layout and boundaries

- `packages/core/src/core` is framework-agnostic. It imports no React and no
  DOM. `src/package-boundaries.test.ts` checks this as text.
- `packages/core/src/react` is the only place that imports React. It draws the
  core's value and owns no logic.
- `packages/core/testing` holds shared test helpers, and `bench/` holds the
  headless benchmark. Both have their own tsconfig and are type-checked.

The current `greeting` function and `<Greeting>` component are placeholders.
Replace them with the real domain and delete this note.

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
- `*.fc.test.ts` — fast-check properties. They run only through
  `pnpm test:fc`, with a larger timeout.
- `spec/` — Bombadil browser properties. Start runs with
  `scripts/property.mjs` so the build, server and sidecar are consistent.

## Property runs

```sh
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

The duplicate check resolves each shared package from the app and from the
real package directory. Two copies fail unless the app dedupes them.
