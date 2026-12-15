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

# Tests

I want tests that run the real code path and check behaviour that matters: the major happy paths, the major sad paths, and the most important invariants. For those, I'm fine with an example test overlapping a property spec, because a concrete example is worth having alongside the general rule. Property specs should state a broad rule and check it against the real code over many generated inputs or sequences of operations, using a simple, independent model only as the judge of the right answer, never as the thing being tested. Where logic is a pure function, I want it tested directly: pass in the inputs, then check the result and any effects it returns. I don't want tests that restate literals or data tables from the code, repeat the code's own logic as the expected answer, exercise a parallel implementation or a helper that production code never uses, or pin down trivial details nobody depends on. A test should fail when real behaviour breaks, not merely because someone deliberately edited a value, and I should be able to understand its purpose in plain language without knowing the internals.
