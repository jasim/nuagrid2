# Property fixture

A page and the Bombadil specs that run on it in a real browser.

`src/` draws the plain example's orders and their lines (its own `orders.tsx`,
not a copy), with Expand all and Collapse all before the grid and a button
after it for Tab to leave to. `spec/smoke.ts` checks that the grid draws rows.
`spec/keyboard.ts` presses keys and clicks at random, and checks where the
cursor and keyboard focus are after each. Its `reach*` rules fail when a run of
60 seconds or more never met the cases the other rules are about.

## Commands

From the repository root:

```sh
pnpm property:test spec/smoke.ts --time-limit 10s
pnpm property:test spec/keyboard.ts --time-limit 90s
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

- `spec/lib/` — action generators (`actions.ts`, `keyboard-actions.ts`) and Bombadil's default rules (`formulas.ts`).
- `spec/extract/` — what the rules read of the page.
- `spec/properties/` — the rules.
- `spec/smoke.ts`, `spec/keyboard.ts` — the runnable specs.
