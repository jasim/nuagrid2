# Contributing

## Setup

Use the Node and pnpm versions named in the root `package.json` (`engines.node`,
`packageManager`):

```sh
corepack enable     # once, so pnpm is the version in packageManager
pnpm install
```

## Commands

Run these from the repository root.

| Command                           | What it does                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `pnpm dev`                        | Builds `@nuagrid2/core` in watch mode and serves the plain Vite example with HMR                  |
| `pnpm build`                      | Builds `@nuagrid2/core` into `packages/core/dist`                                                 |
| `pnpm typecheck`                  | Type-checks the package, the examples and the property fixture                                    |
| `pnpm test`                       | Runs every workspace package's `test` script                                                      |
| `pnpm test:fc`                    | Runs the fast-check property suites                                                               |
| `pnpm bench`                      | Runs the core's headless benchmark scenarios, as one table (`--json` for JSON)                    |
| `pnpm example:dev`                | Starts the plain Vite example; it reads the package's source                                      |
| `pnpm example:node`               | Runs the Node example, which uses the grid runtime without React                                  |
| `pnpm example:build`              | Builds the package, then the example against `dist/`                                              |
| `pnpm example:scale`              | Opens a page that draws very large grids and shows what they cost                                 |
| `pnpm bench:shapes`               | Measures the core at a million rows: flat, wide and nested, with memory                           |
| `pnpm checks`                     | Checks the core against its contract and `ledgers/`; `scripts/checks.mjs` says what each check is |
| `pnpm check:duplicates <app-dir>` | Checks that an app and `@nuagrid2/core` share React and React DOM                                 |
| `pnpm changeset`                  | Creates a changeset                                                                               |

The `pnpm property:*` commands are under [Property runs](#property-runs).

To get a feel for how fast the grid is, on your own machine and in your own
browser, follow [docs/measuring.md](docs/measuring.md).

Inside `packages/core`, `pnpm dev`, `pnpm test:watch`, `pnpm typecheck:watch`
and `pnpm build:watch` keep running.

## Source resolution: the `nuagrid2:source` condition

Every JavaScript export of `@nuagrid2/core` has a private `nuagrid2:source`
branch in `package.json`, beside `types` and `default`:

```json
".": {
  "nuagrid2:source": "./src/index.ts",
  "types": "./dist/index.d.ts",
  "default": "./dist/index.js"
}
```

The package's own Vite dev server, Vitest, both examples' dev runs, the type
checks and the property fixture enable the condition, so they read TypeScript
source. A published consumer resolves `default` and `types` and reads the build.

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
pnpm property:inspect traces/NAME.bin
```

Bombadil returns `0` when the run completes, `1` on an error, and `2` when a
property fails. Headless runs use `chrome-headless-shell`, installed into
`examples/property-fixture/.browsers/` on first use. Set `CHROME` to use an
existing executable, or pass `-- --chrome-variant full`.

See [`examples/property-fixture/README.md`](examples/property-fixture/README.md)
for the spec layout.

## Linking a Nuagrid2 checkout into an app

To work on the package inside another app with hot reload:

1. Depend on the checkout with `link:` in the app's `package.json`:

   ```json
   "dependencies": {
     "@nuagrid2/core": "link:../path/to/nuagrid2/packages/core",
     "react": "19.2.7",
     "react-dom": "19.2.7"
   }
   ```

2. Enable the source condition in the app's Vite config:

   ```ts
   resolve: {
     conditions: ["nuagrid2:source", "module", "browser", "development|production"],
   }
   ```

3. Add `react` and `react-dom` to `resolve.dedupe`, or run
   `pnpm check:duplicates <app-dir>` and follow what it reports.

The duplicate check resolves each shared package from the app and from the real
package directory. Two copies fail unless the app dedupes them.
