---
"@nuagrid2/core": minor
---

`DataSource.fetch` receives the query and the page of the level it reads, beside
its `path`.

- `query` is `{}` and `page` is `{ number: 1 }` when nobody asked for another. A
  data source that reads only `path` works without a change.
- An answer may say which page it is, as `page: { number, isLast, pageCount }`.
  An answer without `page` has all the rows of the list.
- Code that calls a data source's `fetch` itself has to pass `query` and `page`.
  The in-memory data source's own `fetch` needs only `path`. It also takes a
  `query`, and it reads no `page`.
