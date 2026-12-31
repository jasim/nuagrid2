---
"@nuagrid2/core": minor
---

A host can wait for the grid, and can be told what happened in it.

- `runtime.refetchImmediate(path)` sends the command of that name and returns a
  promise. It resolves with a reply of the shape `dispatch` returns.
  `{ ok: true, outcome }` says how the fetch ended: `"ready"` once the new rows
  are in the grid and its listeners were told, `"error"` when the fetch failed,
  and `"disposed"` when the level closed or the grid was disposed first. A
  failed fetch does not reject. A refused command fetches nothing, and the reply
  is `{ ok: false, refusal }`. The level's row need never have been expanded, so
  a host can load a customer's orders before the user expands the customer. A
  level under a row that the grid does not list is refused, with `noSuchRow`,
  and so is one whose level above was never opened itself, with `noSuchLevel`.
  It rejects only when the grid itself breaks, with the error that broke it.
- `runtime.refetchWhenShown(path)` sends the command of that name and returns
  its reply. There is nothing to wait for.
- `runtime.whenIdle()` returns a promise that resolves when no fetch and no save
  is out, and never inside a batch. A fetch that is out for a collapsed level
  counts; one that will be sent only when the level is expanded does not. It
  resolves for a grid that is disposed or that broke.
- `runtime.on(event, listener)` calls `listener` for each `event`, and returns
  what removes it. `"cursorChanged"` hands it where the cursor now is, `"error"`
  an error of the host's own code or a failed load, and `"fault"` the error that
  broke the grid. A listener that throws stops no other, and what it threw is an
  `"error"`.
- `runtime.reportError(error)` hands an error to the `"error"` listeners.
- The types `GridAwaitedReply`, `CursorLocation`, `FetchOutcome` and
  `GridEvents` are exported.

An error goes to `globalThis.reportError`, or the console, as before only when
no listener for it is there. That is so for a load that fails while
`createGridRuntime` runs, since no listener can be there yet.
