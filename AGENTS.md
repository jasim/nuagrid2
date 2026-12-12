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