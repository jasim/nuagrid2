# Property fixture

A page and the Bombadil specs that run on it in a real browser.

`src/` renders the plain Vite example's orders-and-lines columns, with Expand
All, Collapse All and Refetch Orders buttons before the grid, and after it a
button for Tab to leave to and one that unmounts the grid and mounts another.
Refetch Orders leaves keyboard focus where it is; the others take it.

The rows come from `src/orders-store.ts`: plain lists of orders and lines, which
are also what the rules judge the page by. The address chooses the page:

| Option      | What it does                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `?rows=N`   | `N` generated orders in place of the plain example's seven                                                                    |
| `?held`     | A fetch waits until the run answers or refuses it. Without it, every fetch is answered at once                                |
| `?saves`    | Cells can be edited. A save is made at once, or refused for text with the word `refused` in it                                |
| `?new-rows` | With `?saves`: an order's lines end in a blank row, into which a new one is typed, and failed saves are listed below the grid |
| `?box`      | The grid is in a small box that scrolls both ways                                                                             |

## Specs

| Spec               | What it holds                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec/smoke.ts`    | The grid draws rows                                                                                                                                                 |
| `spec/keyboard.ts` | Where the cursor and keyboard focus are after each random key and click                                                                                             |
| `spec/editing.ts`  | Text typed into a cell is afterwards in the cell, saved or marked, or still in the open editor                                                                      |
| `spec/new-rows.ts` | Text typed into a new row is afterwards in a saved row, in a row that is marked or listed as failed, or still in the open editor                                    |
| `spec/loading.ts`  | Each shown level has the source's rows, or an error with Retry, and keyboard focus is not lost, while fetches are answered late, refused or aborted and rows change |
| `spec/scroll.ts`   | A key that moves the cursor shows its whole cell; a press, a refresh, an expansion and a collapse do not scroll                                                     |
| `spec/unmount.ts`  | An unmounted grid lets go of its source, the next one works, and no listener is left on the page (the grid adds none of its own today)                              |

What the source does is an action of the run, as a key press is, so no spec has
a timer or a random delay, and a trace replays. A custom action that throws is
found by `noActionErrors`, since Bombadil itself only logs it.

Shrinking replays the trace many times, so give it a time limit of ten times the
trace or more (`-- --time-limit 5m`), and expect more of a short trace.

A rule with a condition has a `reach*` rule beside it, which fails when no
action of the first 60 seconds met the condition. So a run that is to pass takes
longer than that, on the page that `SPEC_PAGES` in `scripts/property.mjs` gives
the spec. A query after the spec chooses another page.

## Runs of every spec

| Command                      | Each spec runs for | What it is for                                                                                                                                                |
| ---------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm property:short-vitals` | 65 seconds         | Whether the grid is broken outright, and whether the specs themselves still work: each builds, reads the page and reaches every situation its rules are about |
| `pnpm property:full`         | 5 minutes          | What is rare                                                                                                                                                  |

Both run the specs two at a time (`SPECS_AT_ONCE` in `scripts/property.mjs`), to
leave the machine usable, and print one line for each. With seven specs that is
about five minutes for `short-vitals` and twenty for `full`. 65 seconds is the
least that will do for a spec, since no `reach*` rule can fail before 60.

They burn much CPU, so run them sparingly: after several large arcs of changes,
and not for each change. `pnpm property:last-runs` prints when each last ran, at
which commit, how many commits ago, and what failed. The record is kept in the
git directory, which all worktrees of a clone share, and is not committed.

## Commands

From the repository root:

```sh
pnpm property:last-runs
pnpm property:short-vitals
pnpm property:full
pnpm property:test spec/smoke.ts --time-limit 10s
pnpm property:test spec/keyboard.ts --time-limit 90s
pnpm property:test spec/editing.ts --time-limit 90s
pnpm property:test spec/new-rows.ts --time-limit 90s
pnpm property:test spec/loading.ts --time-limit 90s
pnpm property:test spec/scroll.ts --time-limit 90s
pnpm property:test spec/unmount.ts --time-limit 90s
pnpm property:fuzz spec/smoke.ts --time-limit 30s
pnpm property:reproduce traces/NAME.bin
pnpm property:shrink traces/NAME.bin --property PROPERTY
pnpm property:inspect traces/NAME.bin
```

`scripts/property.mjs` is the one way property runs start. It builds the page,
serves it with `vite preview --strictPort`, waits for it to answer, runs
Bombadil, writes the exact Bombadil argument list to `NAME.args.json` beside the
trace, stops the server, and exits with Bombadil's code: `0` completed, `1`
error, `2` violations found. Replay and shrink read the sidecar, so the options
cannot drift.

Bombadil drives Chrome. Headless runs default to `chrome-headless-shell`,
installed into `.browsers/` on first use; set `CHROME` to use another
executable, or pass `-- --chrome-variant full` to run in full Chrome.

## Layout

- `src/orders-store.ts` — the page's rows, its data source, and the fetches that
  wait. `src/fixture.ts` — what the page hands the specs. A spec imports only
  types from `orders-store.ts`, because that module loads `@nuagrid2/core`,
  which needs `Intl`, and Bombadil's runtime for specs has no `Intl`.
- `src/refused-word.ts` — the word that the store refuses to save. It imports
  nothing, so a spec can import its value.
- `spec/*.ts` — the runnable specs.
- `spec/properties/` — the rules.
- `spec/extract/` — what the rules read of the page.
- `spec/lib/` — the actions, the shapes of rule that every spec shares
  (`steps.ts`), the wrapper of custom actions (`custom.ts`), and Bombadil's
  default rules (`formulas.ts`).
