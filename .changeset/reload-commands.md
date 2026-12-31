---
"@nuagrid2/core": minor
---

Reloading a level is two commands, one that says its rows are out of date and
one that always sends a request.

- `{ do: "refetchWhenShown", path }` says that the level's rows are out of date:
  the grid fetches them at once if the level is shown, and once it is shown if a
  row above it is collapsed. A fetch that is out for the level is left to finish
  and its rows are shown, and one more follows it. A level that was never opened
  has no rows to be out of date, and is refused with `noSuchLevel`.
- `{ do: "refetchImmediate", path }` always sends a request, for a hidden level
  too, in place of a fetch that is out. The reply has a `promiseId`, which names
  the wait for it inside the grid: it ends as "ready" when rows read after the
  command have come, as "error" when the fetch failed, and as "disposed" when
  the level closed or the grid was disposed first. When another
  `refetchImmediate` replaces its fetch before that is answered, it ends with
  the new one. When the rows change while its fetch is out, it still ends with
  that fetch, and the level fetches once more: at once if it is shown, and
  otherwise once it is. The level's row need never have been expanded: it stays
  collapsed, and once it is expanded the rows are there. The command is refused,
  and nothing is fetched, when the grid does not know the row: with
  `noSuchLevel` when the level above was never opened itself or the schema has
  no such level under it, and with `noSuchRow` when the level above does not
  list the row.

Breaking change, with what to write instead: `{ do: "refetch", path }` is
`{ do: "refetchWhenShown", path }`, or `{ do: "refetchImmediate", path }` where
the fetch that is out must be replaced, as `refetch` did.
