# Compensating for Data Sources

Read this guide before changing `data-source`, `data-sync`, fetching, paging,
commits, drafts/pending writes, or how `listed-rows`, `open-levels`, `effects`,
`transition`, and `shell` interact with a `DataSource`.

Draw a strict line between **server capriciousness** (which the core absorbs
deterministically) and **missing capabilities or unconfirmed outcomes** (which
the core never guesses or emulates):

- **What the core never guesses or emulates:** When a `DataSource` lacks an
  operation (declared via static `levelAbilities` and optional methods) and rows
  already in memory cannot answer, refuse immediately with a reason—never
  synthesize missing server queries through multi-request scans or probes. When
  a commit throws or loses its connection so the source cannot confirm whether
  it landed, never read rows to decide the write's outcome; an adapter whose
  server can check status does so before answering `commit`, and otherwise
  returns `unclear`. An answer to `commit` must have exactly one known result
  for each change, in order, and the saved row for a new one. An insert has the
  new row's values and no key: the data source or its server makes the key,
  always, and the saved row in the answer has it. The commit runner takes any
  other answer as an error: the `error` listeners are told, and every write of
  the commit is unclear with that error as its reason. A source that saves one
  operation at a time uses `commitEach`, so that a throw is the outcome of its
  own operation alone. Never make up for what an adapter or a server left out.
  Server-computed rollups, sort order, and filter membership come only from the
  source, never from core inference.
- **Stateless source, grid-owned query:** One `DataSource` serves all levels by
  path and holds no session state. The core owns each list's query and page,
  passing the full question on every call. The in-memory source does keep the
  last sorted order of each list, so that a save places one row and does not
  sort them all again. That is a cache: the grid still sends the query with each
  fetch, and the answer is the same without it.
- **Deterministic tickets absorb timing, duplicates, and ignored aborts:**
  Sources may answer synchronously or late, out of order, twice, or after abort.
  Every response enters on a later transition carrying its effect ticket
  (`fetch:<stamp>`, `commit:<stamp>`); if that ticket is no longer in
  `state.effects` because the request was superseded, cancelled, or its level
  ended, `transition` ignores it.
- **An open edit is not a write yet:** What is typed in a cell's editor is the
  cursor's (`Cursor.editOf`), and no view of rows shows it. A fetch leaves the
  edit alone. It becomes an ordinary write when it is saved, or when a collapse
  or a confirmed remove takes its cell away, so nothing typed is lost with a
  row; only text that the column cannot parse is.
- **A refresh never takes the cursor off a row that can be edited:** Answers
  arrive while the user types. If one that leaves the cursor's row out took the
  row away, the cursor would go to the next row and the next key would write
  there. So `recordRowsFetched` names the row that the cursor stays on
  (`rowKeyCursorStaysOn`), and `ListedRows.replaceNodes` puts it back among the
  rows that came. It is then `rowKeyListedForCursor`, and goes after the step in
  which the cursor leaves it. The source need not know: it answers with the rows
  it has. An answer for another query or page than the rows on screen is one the
  user asked for, so it does take the row away, unless an editor is open on it,
  and the cursor goes to the first or the last row of the answer.
- **Serialized commits, pending overlay, and `userEditsSavedDuringFetch`:**
  Edits show immediately as a `PendingWrites` overlay without mutating stored
  rows, while commits go out one at a time in user order. A commit has the
  oldest waiting write and every other waiting write of the same kind (changed
  cells, new rows, or removals) in the same level, so a paste is one commit. The
  kinds are kept apart because an adapter may send its requests side by side,
  and a row's removal could then arrive before its last edit. Once confirmed,
  the saved change—taking any coerced values or server-assigned row key returned
  by the source, and moving a cursor on a saved new row to its new id—is written
  directly into the grid's stored rows **and** recorded in
  `userEditsSavedDuringFetch` on that level's single in-flight fetch so a
  pre-save snapshot arriving late cannot roll a confirmed save backward. When
  that fetch ends, `userEditsSavedDuringFetch` is dropped—no clocks or write-log
  replay. A confirmed save neither replaces the in-flight fetch nor queues
  another, so frequent saves cannot starve a level of fresh rows.
  `DataSync.writes` is the sole owner of pending writes, and `pendingAt` derives
  the per-level overlay on demand. Do not add a mirror pending-cell
  `PersistentMap` inside `DataSync` to avoid scanning `writes`—maintaining it
  across write replacement, cancellation (which can resurrect an older `"sent"`
  write), and commit settlement violates one-owner-per-fact, and
  `commitAnswered`/`sendNextCommit` scan `writes` anyway. Revisit only if
  `pnpm bench` shows `pendingAt` dominating a real user bottleneck.
- **One stale mark per level:** `isStale` says a level's rows must be asked for
  again, whatever the cause: it opened, its rows changed outside, or a save was
  `unclear`. _Sending_ a fetch clears the mark; an answer never does, so a
  change during a fetch is kept and leads to one more fetch after it. A stale
  level is fetched when it is mounted and nothing is out for it. A level is
  mounted when it is shown and, in a grid of `mountedRows: "reported"`, every
  row above it is among the rows that the renderer reported as well; in a grid
  of `"all"`, shown and mounted are the same. Any other level just keeps the
  mark. A fetch that is out when a collapse hides its level finishes, and its
  rows are kept. A fetch whose row the user scrolls past is cancelled
  (`DataSync.cancelFetch`), and the level gets the mark back, so it is fetched
  again when it is mounted again. A fetch that a promise waits for is not
  cancelled. Only `refetchImmediate` replaces a fetch that is out, and it
  fetches a hidden level too: a query or page change uses it and not the mark,
  because the old answer would be for the wrong rows. A failed fetch leaves no
  mark, so it is not retried until the user asks or something changes.
  `DataSync` does not know which levels are mounted: it names the stale ones in
  `SyncTransition.stalePaths`, and `GridDraft.updateSync` calls `fetchStale` for
  those that are. Keep `DataSync` callback-free rather than threading an
  `isLevelMounted` predicate into its updates: expansion, a report of mounted
  rows, and an answer that moves rows from under a collapsed one
  (`reconcileLevelsAfterExpansion`), still need `fetchStale` independently when
  they mount stale levels, so a callback would smear visibility across
  `DataSync`'s API and tests without removing `fetchStale`. Keep
  `SyncTransition` a single fixed-shape transition type as well—`commitAnswered`
  updates both writes and staleness, and `GridDraft.updateSync` relies on one
  uniform pathway.
- **Explicit failure states cleared only by user action:** Refused and `unclear`
  writes stay overlaid on their cell or row until the user retries, cancels the
  write, or edits over it; no fetch clears them. A write that fails when the
  user has already made a newer write to its cell (or removed its row) is
  dropped without a mark. An `unclear` answer marks its level and the levels
  above it stale at once, because the stored row may be wrong; the write itself
  stays marked. A new row is read-only from submission until its answer, so no
  edit waits on an insert that may fail. No write is dropped because of what the
  server sent. Collapsing a row keeps its detail levels, and when a level _ends_
  (its master row leaves the parent data, as when a new query or page leaves it
  out) its rows and fetches go but its writes stay: they are the user's input,
  which the user did not take back. One that waits is still sent in its turn,
  one that failed is reached through the list of failed saves, and both are
  shown on their cells again if the level comes back. So no command is refused
  for work below its level.
- **What a save changed beyond its answer is the data source's to report:** The
  answer to a save can carry what the server made of the row and its master row
  (`masterValues`), and these show with no fetch. Anything else a save changed
  that its answer does not say—a master row's total, other rows, a level further
  up, the order, what a filter lets through, where a row stands in a tree or a
  group, what a heading or a total counts—the data source reports through
  `subscribeRowsChanged`, once the save is made: a report sent before that reads
  the old rows. The grid reads nothing again by itself after a confirmed save;
  it does not know what the save changed, and a fetch in case it changed
  something would be a guess. After an `unclear` save it does, because nobody
  can say what was saved, so nobody can report it.
- **Whether a row has details is the data source's to say:** The grid fetches
  the rows under a row when it is expanded, so it cannot know before that
  whether there are any. A source that knows there are none answers with
  `hasDetails: false` on the row. The row then has no expansion control,
  `setDetailsExpanded` is refused with `notExpandable`, and nothing is fetched
  under it. If a later answer says so of an expanded row, its detail levels end
  as they do when the row leaves. Omitted means that the source does not know,
  and the row can be expanded. An empty answer changes nothing on the row above:
  its control would vanish after a press, and the list can get rows later. The
  in-memory source does not derive the field from `childLevels`, since an empty
  list may be one that the user adds the first row to.
- **Which rows a search matched is the data source's to say:** A search in a
  tree also returns the rows above a match, and only the source knows which rows
  matched. It writes `isContextOnly: true` on the others. The renderer mutes
  them. The transition that puts the answer in expands each collapsed row that
  has the field now and did not have it among the rows before, because otherwise
  the match would be hidden. A row that had it before is left alone, so that a
  refetch does not undo what the user collapsed. No state is kept for this: the
  rows before are there to compare with. A `variant` cannot say it, because the
  core never acts on one.
- **`focusRow` looks only among rows that the grid has:** It expands what hides
  the row, opens the levels on the way, and waits for the first rows of each.
  When a page does not have the row, the outcome is `cannotFind`: the grid
  cannot know whether another page has it, and it does not turn pages to look.
- **The order and the depths are the data source's, after a save too:** The grid
  knows no parent keys, so it cannot see that a saved value moved a row. A
  source that lays rows out as an outline (`layOutByParentKey`,
  `layOutByGroups`), or adds a total, reports the level after each save it makes
  there, but for one it knows moved no row and changed no total; without the
  report a row stays where it was, and a total what it was, until a refresh. It
  filters and sorts first and lays out last: rows left out of an outline would
  leave those under them under another row, and that is a valid outline, so
  nothing can refuse it. A page is cut between the two (see
  [Queries and pages](#queries-and-pages-what-a-data-source-is-sent-and-what-it-answers)).
  `fetch` is asked for the rows of every level, so it lays out only the levels
  that are a tree or in groups: the lines of an order have no status, and would
  all come under a heading "(Blank)". A total of the level is added after the
  layout (`appendTotalRow`), or it would be laid out as one of the rows. What a
  layout throws, as for parents in a loop or a value that cannot name a group,
  fails the fetch: the level shows the error and keeps the rows it had. A
  confirmed remove takes out only the row it named. What becomes of the rows
  that were under it, whether they go too or stand elsewhere, is for the next
  answer to say, and a host that wants them removed names them in `removeRows`.

## Queries and pages: what a data source is sent, and what it answers

This part is for the author of a data source. `fetch` receives the level's
`path`, its `query` and its `page`:

```ts
fetch: async ({ path, query, page }, signal) => {
  const { rows, pageCount } = await fetchRows(path, query, page, signal);
  const isLast = page.number >= pageCount;
  return { nodes: rows, page: { number: page.number, isLast, pageCount } };
};
```

### The query

- `query.sort` is a list of columns and directions, the most significant first.
  `query.filter` has conditions on columns and a search text. A header writes
  the first and the host's own controls write the second. Both are left out when
  nobody asked for them, and the query is `{}` when nobody asked for anything.
- Every other field is the host's own, such as a region, a page size or a
  grouping. Its type is `unknown`, so the source narrows it.
- A query must be data that JSON can write, because the grid compares two
  queries by the text `JSON.stringify` gives. An equal query is not fetched. The
  same fields in another order make a different text, so they are fetched once
  more.
- A source that is asked for a sort or a filter it cannot do throws or rejects.
  The level then shows the error and keeps its rows. If the source ignored the
  sort, the header would show an arrow over rows that are not sorted. The grid
  cannot find this out, so a host sets `isSortable` only on the columns that its
  source can sort by.
- `createInMemoryDataSource` sorts and filters by the columns it is given for
  each level, because they hold the comparisons and the filters. A fetch that
  sorts or filters a level without them fails:

  ```ts
  createInMemoryDataSource(rows, { columns: { orders: orderColumns } });
  ```

- A `fetch` that wraps another source passes it the whole request. The in-memory
  source also accepts a request without a `query`, so a wrapper that passes only
  `{ path }` compiles, and its list is never sorted or filtered.

### The page

- `page` is always sent, as `{ number: 1 }` when nobody asked for one. A source
  that sends whole lists ignores it and leaves `page` out of its answer. The
  grid then takes the answer for the whole list.
- An answer with a `page` must have the `number` that was asked for, and
  `isLast` as a boolean. Any other fails the fetch, and so does `page: null`.
  The grid needs `isLast` to know whether Next leads anywhere, and where the
  list ends.
- `pageCount` can be left out by a server that cannot count cheaply. The pager
  then shows "Page 3", without the count and without Last.
- A page beyond the last is an empty page with `isLast: true`. It can be asked
  for, for example when rows were removed after the user came to the last page.
- The blank row and the new rows that are not saved belong to the end of the
  list, so the grid lists them only under an answer without a `page`, or with
  `isLast: true`. They also stay while the cursor is on one of them and a save
  fills the last page. A host with an Add button therefore turns to the last
  page before it adds a row. On any other page `addDraft` is refused with
  `notWritable`:

  ```ts
  await runtime.setPage(path, { number: pageCount });
  runtime.addDraft(path, { customer: "Northwind" });
  ```

### Detail rows in a grid that mounts only the rows in view

In a grid created with `mountedRows: "reported"`, the rows under an order are
fetched only while the order is mounted, which means in view or a few rows away
from it. Expanding every order of a list of 100,000 therefore sends about as
many requests as there are orders near the view, and more as the user scrolls.
The list of orders itself is fetched whole, or page by page, as in any grid.

A data source needs nothing new for this, but it sees two things more often:

- **A request is cancelled when its order is scrolled past.** The grid aborts
  the `signal` that `fetch` was given, and ignores what the request still
  answers. Pass the `signal` on to the server call. A server answers only a few
  requests at a time, so the lines where the user stops would otherwise wait
  behind those of every order on the way.
- **The same level is asked for again** when its order comes back into view, in
  a new call of `fetch` with a new `signal`. Lines that had arrived are kept and
  are not asked for again, unless they are out of date.

Three requests are not cancelled: one that a host waits for with
`refetchImmediate`, `setQuery` or `setPage`, one whose order was collapsed, and
one whose order a sort moved out of view.

A fast scroll can start and cancel many short requests. A data source that wants
fewer waits about 100 ms before it sends, and sends nothing if the request was
cancelled by then. The lines come that much later in return:

```ts
const waitingOrders: DataSource = {
  ...orders,
  fetch: async (request, signal) => {
    if (levelNameOf(request.path) === "lines") {
      await new Promise((resolve) => setTimeout(resolve, 100));
      signal.throwIfAborted(); // The order was scrolled past.
    }
    return orders.fetch(request, signal);
  },
};
```

### Totals and groups on a page

A source that has all the rows of a list cuts the page itself, with `cutPage`.
The order of the steps matters, because each one counts the rows it is given:

1. Filter and sort.
2. Cut the page.
3. Lay the rows out, as a tree or in groups.
4. Add a total.

```ts
const pagedOrders: DataSource = {
  ...orders,
  fetch(request) {
    const matching = orders.fetch(request).nodes; // filtered and sorted
    if (levelNameOf(request.path) !== "orders") return { nodes: matching };
    const { nodes, page } = cutPage(matching, request.page, 50);
    const totalRow = {
      rowKey: `page-total-${page.number}`,
      levelName: "orders",
      values: { number: "Page total" },
    };
    return { nodes: appendTotalRow(nodes, columns, totalRow), page };
  },
};
```

- **`cutPage` counts every row**, headings and totals too. After a layout, a
  page of 50 would hold fewer than 50 orders, and could end in a heading whose
  orders are on the next page.
- **A total counts the rows it is made from.** In the example that is one page,
  so its label should say "Page total". A user who reads "Total" expects the
  whole list. For that, make the total from every matching row and put it below
  the page:

  ```ts
  const totalOfAll = appendTotalRow(matching, columns, totalRow).at(-1)!;
  return { nodes: [...nodes, totalOfAll], page };
  ```

- **Give the total a row key of its page**, such as `page-total-3`, also when it
  is the total of the whole list. The cursor stays on a row whose key is in the
  new answer. With one key for every page, a page turn would lead the cursor
  from total to total, and not to the first row of the next page.
- **A page of a grouped list holds that many rows, not groups.** A group that
  goes on over the end of a page has a heading on both pages, and each heading
  counts and totals the rows of its own page. A heading that is to count the
  whole group must come from a source that knows the whole group. Sort by the
  grouped column first, or the rows of one group are spread over many pages.
- **A page of a tree can leave a parent out.** `layOutByParentKey` puts a row at
  the top when its parent is on another page. So page a tree only when the
  source can cut it between whole branches.
