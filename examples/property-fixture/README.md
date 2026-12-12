# Property fixture

The smallest useful Bombadil setup: one page, one extractor, one action and
one property.

`src/` renders `<Greeting name="world" />` and nothing else. The spec checks
that the rendered text is `Hello, world!` in every state, while Bombadil sends
`Wait` actions.

## Commands

From the repository root:

```sh
pnpm property:test spec/smoke.ts --time-limit 10s
pnpm property:fuzz spec/smoke.ts --time-limit 30s
pnpm property:reproduce traces/NAME.bin
pnpm property:shrink traces/NAME.bin --property PROPERTY
pnpm property:inspect traces/NAME.bin
```

`scripts/property.mjs` is the one way property runs start. It builds the page,
serves it with `vite preview --strictPort`, waits for it to answer, runs
Bombadil, writes the exact Bombadil argument list to `NAME.args.json` beside
the trace, stops the server, and exits with Bombadil's code: `0` completed,
`1` error, `2` violations found. Replay and shrink read the sidecar, so the
options cannot drift.

Bombadil drives Chrome. Headless runs default to `chrome-headless-shell`,
installed into `.browsers/` on first use; set `CHROME` to use another
executable, or pass `-- --chrome-variant full` to run in full Chrome.

## Layout

- `spec/lib/actions.ts` — the `Wait` action generator.
- `spec/lib/formulas.ts` — Bombadil's default rules.
- `spec/extract/core.ts` — reads the rendered greeting.
- `spec/properties/structure.ts` — the one property.
- `spec/smoke.ts` — the runnable spec.
