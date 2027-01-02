# @nuagrid2/core

A data grid whose rows can have further levels of rows under them, such as
orders and their lines. The grid's state and behaviour are in a runtime that
does not depend on React; the React components draw it.

| Entry                      | What it exports                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `@nuagrid2/core`           | The runtime, data sources, node tables, topics, and the types around them. Imports no React and no CSS, so it also runs in Node |
| `@nuagrid2/core/react`     | `<NuagridRoot>`, which draws a runtime, the column presets and the hooks, and the parts of the runtime a React host uses        |
| `@nuagrid2/core/index.css` | The stylesheet                                                                                                                  |

## With React

```tsx
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  number,
  text,
  useOwnedGridRuntime,
  type GridSchema,
} from "@nuagrid2/core/react";
import "@nuagrid2/core/index.css";

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      childLevels: [],
      options: {},
      columns: [
        text({ id: "customer", name: "Customer" }),
        number({ id: "total", name: "Total" }),
      ],
    },
  },
};

const orders = createInMemoryDataSource([
  {
    rowKey: "1",
    levelName: "orders",
    values: { customer: "Northwind", total: 400 },
  },
]);

export function Orders() {
  const runtime = useOwnedGridRuntime(() =>
    createGridRuntime({ schema, dataSource: orders }),
  );
  if (!runtime) return null;
  return (
    <GridRuntimeProvider runtime={runtime}>
      <NuagridRoot />
    </GridRuntimeProvider>
  );
}
```

The page holds the same `runtime` the grid is drawn from, so its own buttons and
scripts can do all that the next section shows. `useOwnedGridRuntime` makes it
once, when the page is mounted, and disposes it when the page goes.
`<NuagridRoot>` takes an `interceptKey` function, which is asked about each key
before the grid uses it and returns `"consumed"` to keep it.

A page that shows date or timestamp columns must call `setDisplayTimeZone` once,
before the first grid renders.

## Without React

```ts
import {
  createGridRuntime,
  createInMemoryDataSource,
  createRootPath,
  rowCount,
  rowsBetween,
  topics,
} from "@nuagrid2/core";

const grid = createGridRuntime({
  schema: {
    rootLevelName: "orders",
    levels: { orders: { columns: [{ id: "customer" }], childLevels: [] } },
  },
  dataSource: createInMemoryDataSource([
    { rowKey: "1", levelName: "orders", values: { customer: "Northwind" } },
  ]),
});

const rows = grid.read(topics.listedRows(createRootPath("orders")))!;
console.log(
  rowsBetween(rows, 0, rowCount(rows)).map((row) => row.values.customer),
);

grid.dispose();
```

- `dispatch` runs a command, such as `setDetailsExpanded` or `moveCursor`. It
  returns `{ ok: true }`, or a refusal that says why the command did not apply.
- `refetchWhenShown` says that a level's rows are out of date: they are fetched
  now, or once the level is shown. A fetch that is out finishes first, and one
  more follows. `await refetchImmediate(path)` always fetches, in place of one
  that is out and also before the level's row was ever expanded. It gives
  `{ ok: true, outcome }`, with `"ready"`, `"error"` or `"disposed"`, or
  `{ ok: false, refusal }`.
- `await setQuery(path, query)` sorts and filters a level, and
  `await setPage(path, { number })` shows another page of it: see
  [Sorting, filtering and pages](#sorting-filtering-and-pages).
- `writeCells` writes cells, which show the new values at once, and asks the
  data source to save them. A cell's `writeState` says that it is being saved,
  or was not, and why; `retryWrite` and `cancelWrite` act on one that was not.
  `topics.failedWrites()` lists those, also when their level is closed.
- `addDraft`, `submitDraft` and `removeRows` add and remove rows: see
  [New rows and removes](#new-rows-and-removes).
- `setRowExpanded` and `setAllRowsExpanded`, both commands, hide and list the
  rows under a row: see [Rows under rows](#rows-under-rows).
- `await focusRow(rowId)` puts the cursor on a row and scrolls to it: see
  [Going to a row](#going-to-a-row).
- `whenIdle` resolves once no fetch and no save is out.
- `on` calls a listener for an event: `cursorChanged`, `rowActivated`,
  `writeSaved`, `writeFailed`, `error` or `fault`. `reportError` hands an error
  of the host's own to the `error` listeners.
- `read` returns the current view of a topic, such as a level, a row or a cell.
- `subscribe` calls a listener when the view of one topic changes.
- `batch` calls each listener at most once for all the changes made in it.

[`examples/node/orders.ts`](../../examples/node/orders.ts) uses most of these,
with sorted rows, rows in pages, and rows fetched from a server.

## Sorting, filtering and pages

The grid sends two values with every `fetch`, and the data source answers with
the rows they ask for:

- The **query** says how the list is sorted and filtered, and can hold fields of
  your own, such as a region or a grouping.
- The **page** is a page number, counted from 1.

The grid keeps both for each open level, so every refresh and every Retry asks
for the same list again. It does not sort or filter the rows itself. Your data
source does that, so a server can sort in its database.

While the rows of a new query or page are fetched, those on screen stay, and are
dimmed when it takes longer than 300 ms. The level's view then has
`areRowsOfOldQueryOrPage`. A level that reads the same list again, as after a
save, is not dimmed, because its rows are the right ones.

```ts
const ordersOfServer: DataSource = {
  fetch: async ({ path, query, page }, signal) => {
    const { rows, pageCount } = await fetchOrders(path, query, page, signal);
    const isLast = page.number >= pageCount;
    return { nodes: rows, page: { number: page.number, isLast, pageCount } };
  },
};
```

A source that sends whole lists ignores `page` and answers with `nodes` alone.
[Queries and pages](../../docs/data-sources.md#queries-and-pages-what-a-data-source-is-sent-and-what-it-answers)
says what a data source is sent and must answer, and how to put totals and
groups on a page.

### Headers that sort

A header sorts when its column has `isSortable: true`. Each press asks for the
next sort: ascending, then descending, then none. A press with Shift keeps the
columns that the list is sorted by already, and each of their headers then shows
its rank. The in-memory source also needs the columns of the level, because they
hold the comparisons:

```tsx
const columns = [
  text({ id: "customer", name: "Customer", isSortable: true }),
  number({ id: "total", name: "Total", isSortable: true }),
];
const orders = createInMemoryDataSource(rows, { columns: { orders: columns } });
```

- `isSortable` is false when left out, also for a column preset. Set it where
  your data source can sort by the column. The grid cannot check this: over a
  source that ignores `query.sort`, the header shows an arrow and the rows stay
  as they were.
- Without `columns` for the level, the in-memory source fails a fetch that sorts
  or filters. The level then shows the error and keeps the rows it had.
- `query.sort` is a list, the most significant column first. A data source of
  your own sorts by all of them.
- For a header of your own, `toggleSortInQuery(query, colId)` gives the query
  for the next press, and `toggleSortInQuery(query, colId, "kept")` the one for
  a press with Shift. Pass it to `setQuery`.

### The menu of a column

Every column with `isSortable: true` has a menu with "Sort ascending" and "Sort
descending". Each sorts by this column alone. Alt+Down opens it on a cell of the
column, and Escape closes it and goes back to the cell.

`renderColumnMenuContent` draws your own part below the two sorts, such as a
form that filters by the column. With it, each of these headers also has a
button for the menu. It shows while the pointer is over the header, and always
on a touch screen:

```tsx
<NuagridRoot
  renderColumnMenuContent={({ path, column, close }) => (
    <MinimumForm
      autoFocus
      onApply={(value) => {
        const query = runtime.read(topics.level(path))?.query;
        void runtime.setQuery(path, {
          ...query,
          filter: {
            conditions: [{ colId: column.id, operator: "gte", value }],
            search: "",
          },
        });
        close();
      }}
    />
  )}
/>
```

- `path` is the one open list that the header belongs to. Under a row, the query
  that you set there changes the rows under that row, and no others.
- It is a popover and not a menu of items, so it holds fields and lists. A
  control with `autoFocus` has the focus when it opens. Without one, the first
  sort has it.
- `close()` closes it and gives the focus back to the cursor.
- A column without `isSortable` has no menu.
- A list under a row that has no rows draws nothing, as long as it asks with the
  query that it opened with. Once the user has sorted or filtered it, its
  heading and headers stay, so that the filter can be changed. Show what the
  list is filtered by after its
  [heading](#the-heading-of-a-detail-level-and-a-link-beside-it).

### A search field, or a filter of your own

The grid draws no filter controls. A control of yours reads the level's query
from its topic and sets a new one. This one stands outside the grid:

```tsx
function SearchField({ runtime }: { runtime: ReactGridRuntime }) {
  const query = useTopic(runtime, topics.level(ordersPath))?.query;
  const search = (text: string) =>
    void runtime.setQuery(ordersPath, {
      ...query,
      filter: text === "" ? undefined : { conditions: [], search: text },
    });
  return (
    <input
      type="search"
      value={query?.filter?.search ?? ""}
      onChange={(event) => search(event.target.value)}
    />
  );
}
```

- `setQuery` replaces the whole query. Spread the one that is there, or the sort
  and your own fields are lost.
- `filter` has the type `LevelFilter`: a list of conditions, each on a column,
  and a search text. The in-memory source finds the rows that meet every
  condition and have each word of the search in some column that has a filter.
  The column presets give their columns one. A condition on a date column has
  the date as text, `"2026-12-01"`, and one on a timestamp column has ISO text
  with `Z` or an offset, `"2026-12-01T10:00:00Z"`.
- A new query starts at page 1. An equal query fetches nothing, and `setQuery`
  resolves with the outcome `"unchanged"`. So a host can write the query to the
  URL and set it again from there without a second fetch.
- Two queries are equal when `JSON.stringify` writes the same text for both. So
  a query must be data that JSON can write. A `Map` or a `Set` in it would
  always look the same, and a change in it would not be fetched. The same fields
  in another order count as a different query, which costs one more fetch.
- An open edit in the level is saved first. While its editor holds text that its
  column cannot parse, `setQuery` and `setPage` are refused with `editUnparsed`.
- `createGridRuntime` takes `initialQueries` and `initialPages`, by level name,
  for a list that opens sorted or at a page from the URL.

### The pager

`<NuagridRoot>` draws no pager. Place one on your page, as you do the list of
failed saves:

```tsx
<LevelPager runtime={runtime} path={ordersPath} />
```

- It draws First, Previous, "Page 3 of 12", Next and Last. Last and the count
  need a `pageCount` in the data source's answer. It draws nothing when the
  answer has no `page`, or when the list has one page.
- Down on the grid's last row, and Enter in an editor there, go to Next while
  there is a next page. Up on the first row goes to Previous while there is an
  earlier page. Tab, Page Down and Ctrl+End never go to the pager. The keys lead
  only to the pager of the root list. The pages of a detail list do not count
  for them.
- A pager placed under a grid whose height follows its rows moves when a row is
  added, and a press on it at that moment can be lost, so give the grid's box a
  fixed or minimum height.

A host can draw its own pager, with `runtime.setPage` and the `page` in the view
of `topics.level(path)`. For the keys, it listens for the request to focus it:

```ts
// Set it to false again when the pager loses focus, and when it is pressed with the pointer.
let isFocusFromGrid = false;

runtime.onDomNotice(({ path, request }) => {
  if (request.kind !== "focusPager" || path !== ordersPath) return;
  (request.button === "next" ? nextButton : previousButton).focus();
  isFocusFromGrid = true;
});

async function turnTo(number: number) {
  const reply = await runtime.setPage(ordersPath, { number });
  if (reply.ok && reply.outcome === "ready" && isFocusFromGrid)
    returnFocusToRows();
}

function returnFocusToRows() {
  isFocusFromGrid = false;
  // After a page turn the cursor is on the new page by now. The user goes on from there.
  const cursor = runtime.read(topics.cursor());
  if (cursor.at !== "none")
    runtime.dispatch({ do: "moveCursor", to: cursor, focus: "take" });
}
```

- Remember how focus came to the pager, as `isFocusFromGrid` does, and do not
  test whether the button still has focus. Next is disabled on the last page,
  and the browser takes focus from a disabled button without a blur event. For
  the same reason `returnFocusToRows` sets `isFocusFromGrid` to false itself.
- Call `returnFocusToRows` also for the arrow key that leads back to the rows:
  Up on Next, and Down on Previous. Call `preventDefault` for both arrow keys on
  these buttons, or the browser scrolls the page.
- With no pager on the page, and no listener of your own, Down on the last row
  of a page does nothing while there is a next page. Enter in an editor there
  saves the edit and stays on the cell. Up on the first row does nothing while
  there is an earlier page.

The [orders in pages](../../examples/plain-vite/src/pages.tsx) have all of this:
headers that sort, a search field, the pager and a page total.

### The heading of a detail level, and a link beside it

Above the rows under a row stands the name of their level. `label` gives it
other words, and `renderLabelLink` draws a link after them. A detail level has
no pager, so when your data source answers with its first page only, this link
is how the user gets to the rest:

```tsx
const orderLines: LevelSchema = {
  name: "lines",
  label: "Order lines",
  renderLabelLink: ({ path }) => <LinesLink path={path} />,
  columns: lineColumns,
  options: {},
  childLevels: [],
};

function LinesLink({ path }: { path: LevelPath }) {
  const lines = useTopic(runtime, topics.level(path));
  // The order that the lines are under.
  const orderId = pathEdgesOf(path).at(-1)!.rowKey;
  return (
    <a href={`/lines?order=${encodeURIComponent(orderId)}`}>
      {lines?.page?.isLast === false
        ? `First ${lines.rowCount} shown · Open all`
        : "Open"}
    </a>
  );
}
```

- Say so when rows are left out, as `LinesLink` does. Otherwise the last row
  drawn looks like the last one there is.
- The link is an ordinary one: a press, Enter, and Cmd or Ctrl with a press do
  what the browser does with a link. Tab reaches it from outside the cells, so
  from a cell the user presses Escape first.
- The label is also in the texts "Loading …" and "Failed to load …", in the list
  of failed saves and in the pager's accessible name.
- The root level has no heading, so its `renderLabelLink` is not called. A
  detail level without rows draws nothing, and so it has no heading either,
  unless the user has sorted or filtered it.

The
[orders with their first lines](../../examples/plain-vite/src/order-lines.tsx)
do this, and the link opens all the lines of an order.

## Widths of columns

A column's `width` in the schema is a name, such as `"date"`, or limits in
pixels, `{ minimum, maximum }`. Without a `maximum` the column shares the space
that the others leave.

A person changes a width by dragging the edge of a column in its header. A
double press there makes the column as wide as its header and its cells on the
page. The limits of the schema do not hold for such a width, and the smallest is
48 px. All open levels of one name, such as the lines of each order, have the
same widths.

The grid keeps these widths while it is drawn. To have them again at the next
visit, save them:

```tsx
<NuagridRoot
  initialColumnWidths={{
    orders: JSON.parse(localStorage.getItem("widths:orders") ?? "{}"),
    lines: JSON.parse(localStorage.getItem("widths:lines") ?? "{}"),
  }}
  onColumnWidthsChange={(levelName, widths) =>
    localStorage.setItem(`widths:${levelName}`, JSON.stringify(widths))
  }
/>
```

- `onColumnWidthsChange` is called once for each drag, when it ends, and after a
  double press. `widths` holds every column of the level that a person gave a
  width, such as `{ note: 420, total: 140 }`.
- `initialColumnWidths` is read once, when the grid is first drawn. A width of a
  column that is no longer in the schema does nothing.
- The line between two headers shows while the pointer is over the header. To
  show it always, give `--nua-grid-column-resize-handle-color` a color.

### The column that stays in view

When the columns of a level are wider than the box that scrolls, the column that
names the row stays in view while the others scroll sideways, so that a person
sees which row a value is of. It is the column with `cardPlace: "title"`:

```ts
columns: [
  identifier({ id: "id", name: "ID" }),
  { ...text({ id: "name", name: "Name" }), cardPlace: "title" },
  // …
];
```

- It can stand anywhere in the list. It scrolls with the others until it comes
  to the left edge, and stops there, beside the checkboxes, or whatever else the
  level has for its `rowSelector`. In a level without such a column only those
  stay.
- The rows under a row have a column of their own that stays.
- A title whose smallest width is more than 420 px scrolls with the others, also
  when a person made it that wide. Otherwise a long name could fill the whole
  box, and no other column would ever come into view.
- A box that scrolls should have no padding at its left, because the columns
  would be seen in it as they scroll past. Put that space inside the box.

## Cards on a narrow screen

With `presentation="cards"` each row is drawn as a card: its cells stand under
each other, each with its column's name before the value. The host decides when,
by the width of its page or by what the user chose:

```tsx
<NuagridRoot presentation={isNarrow ? "cards" : "tabular"} />
```

Two columns can stand on the first line of a card. `cardPlace: "title"` puts a
column at its start, without the column's name, and `cardPlace: "corner"` puts
one short value at its end, such as the id or the amount:

```ts
columns: [
  { ...identifier({ id: "id", name: "ID" }), cardPlace: "corner" },
  { ...text({ id: "customer", name: "Customer" }), cardPlace: "title" },
  currency({ id: "total", name: "Total" }),
];
```

- The rows and cells are the same as in a table. A press anywhere on a card is a
  press on one of its cells, so `activatesRowsOn` works as before, and the
  cursor, the expanded rows and an open editor stay when `presentation` changes.
- The keys are those of a table. Up and Down go to the same column of the card
  before or after, and Tab goes to the next column.
- Cards have no column headers, so a host that lets people sort them draws its
  own control and calls `runtime.setQuery`. The sums of highlighted cells are
  not shown.
- In a table the column with `cardPlace: "title"`
  [stays in view](#the-column-that-stays-in-view).
- An empty field keeps its line, so that it can be filled in. To leave empty
  fields out, hide a cell whose `[data-grid-part="cell-content"]` is `:empty`.
  Do not hide the cell with `data-cursor`, which has keyboard focus.

## Long lists

By default the grid mounts every row: each one has its elements on the page.
That is comfortable up to a few thousand rows. For a longer list, create the
grid with `mountedRows: "reported"`:

```ts
createGridRuntime({ schema, dataSource, mountedRows: "reported" });
```

`<NuagridRoot>` then mounts only the rows in view and a few on each side, with
empty blocks for the rest, so that the scrollbar is right. The rows under an
expanded row are treated the same way. The option is fixed for the life of the
grid.

| `mountedRows`        | Choose it for                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `"all"`, the default | A short list, a page that is printed, and a test that looks for rows on the page             |
| `"reported"`         | A list of thousands of rows, and a list whose expanded rows fetch many details from a server |

**What is lost with `"reported"`:** the browser's own search and its printing
see only the rows that are on the page. Give users a search field that sets the
query, and print from a grid of `"all"`.

What the user gets:

- The row with the cursor stays mounted wherever the user scrolls, so keyboard
  focus and the text in an open editor are kept.
- The rows under an expanded row are fetched only while that row is in view or
  near it. When the user scrolls past before they arrive, the request is
  cancelled, and it is sent again when the row comes back.
  [Detail rows in a grid that mounts only the rows in view](../../docs/data-sources.md#detail-rows-in-a-grid-that-mounts-only-the-rows-in-view)
  says what your data source sees.
- Each list has `aria-rowcount` and each row `aria-rowindex`, so that a screen
  reader can tell how long the list is. A grid of `"all"` has neither, because
  all its rows are on the page.

What your page has to do:

- **Something must scroll.** That can be the grid's own box, a box of yours
  around it, or the page, also when `body` is what scrolls. A box around the
  grid that scrolls needs a height of its own. If it grows with its rows and the
  page does not scroll either, the user cannot reach the other rows.
- **Check CSS rules that count rows,** such as `:first-child`, `:last-child` or
  stripes made with `:nth-child`. They now count the rows that are mounted, and
  the empty blocks before and after them, so they apply to other rows than
  before, and to others again after a scroll. The grid's stylesheet has no rule
  that depends on a row being the first or the last of its list.
- **Do not expect the list to scroll by itself** after Next, a sort or a filter.
  It stays where it was scrolled, in a grid of `"all"` too. If the new list is
  shorter, the browser stops at its end.

What to know about heights and size:

- You give no row heights. The grid measures rows as they are mounted, and takes
  the first row it mounted as the usual height. A row of another height, such as
  a total, an expanded row or one whose text wraps, is measured when it is
  mounted. Until then the scrollbar is an estimate. The rows in view stay where
  they are when it is corrected.
- While the rows under an expanded row load, the grid keeps room for the usual
  number of them. If more or fewer come, the rows below move.
- If many rows turn out to have other heights than expected, the grid can take a
  few frames after a scroll or a key to settle. This changes only when rows are
  drawn, and no data.
- The list can have any number of rows. Browsers cannot draw a list of any
  height, so one that is taller than 6,000,000 px, about 181,000 rows of 33 px,
  is drawn that tall. The wheel and the keys move it as far as any other list. A
  drag of the scrollbar goes to about the same part of the list, and reaches
  both ends exactly. After a very long way by the wheel, the thumb of the
  scrollbar can be a little off its place until the next drag.
- **The rows under one expanded row may not be taller than 6,000,000 px
  together.** That is about 190,000 lines in one order.
- In a list above that height, a few rare cases are not handled. No data and no
  typed text is lost in them, and a drag of the scrollbar or Ctrl+Home puts the
  view right:
  - When the user opens an editor, drags the scrollbar far away and types on,
    the list can land in a wrong place.
  - Page Down on the last row, or Page Up on the first, can move the view when
    the user has dragged away from that row.
  - When the browser is zoomed in, a slow drag of the scrollbar moves the list
    less than its share.
  - When one order has more than about 3,000 lines, the wheel may not reach the
    first row, an arrow key may not bring the cursor into view, and the wheel
    can jump to other rows.
- The details of rows that were scrolled past stay in memory, without a limit.
  An order with nine lines takes about 2.4 KB, beside the values of its lines.
- The option changes which rows are mounted, and not which are loaded: the list
  is still fetched whole, or a page at a time.
- Every column is mounted, also those scrolled out of view, so a scroll costs
  more in a list with many columns.
- This was tried in Chrome and Firefox. It was not tried in Safari yet, so
  nothing is promised there.

A renderer of your own, in a grid of `"reported"`, says which rows it has
mounted with the command `{ do: "setMountedRows", path, rows: { from, to } }`.
`rows` are positions in the list, `to` not included. Until it does, no details
are fetched. `<NuagridRoot>` sends this command itself.

[docs/measuring.md](../../docs/measuring.md) shows how to see on your own
machine what a long list costs, with both options.

## Cells that can be edited

The user can edit a cell when its column has an `edit` and the data source can
write its level (`canWrite` in `levelAbilities`, true when the source has a
`commit`). A column of the presets, such as `text` or `number`, has one unless
it says `edit: "none"`, and an `identifier` column has none. A total, a group
heading and a row that is being saved are read-only.

[Saving changes](#saving-changes) shows how to write the `commit`.

A column can lock its cell on some rows with `canEdit`. The amount of an entry
that is posted is final, and that of any other entry is typed:

```ts
number({
  id: "amount",
  name: "Amount",
  edit: { canEdit: (row) => !row.values.isPosted },
});
```

- No editor opens on a locked cell, and its view has `isEditable: false`. The
  other cells of the row are as they were.
- `canEdit` may read only the row it is given. The grid asks it again when the
  row changes, and not when something outside the row does, such as who is
  signed in.
- `canEdit` is asked for new rows too. The blank row has no values yet, so a
  condition that needs one, such as `row.values.status === "open"`, locks the
  cell there unless it also allows `row.kind === "draft"`.
- When a row arrives with the cell locked while its editor is open, the edit
  ends, and what was typed is saved unless the column cannot parse it.
- `canEdit` can only lock a cell. It cannot make a cell of a total editable.
- A locked cell still counts in a sum. Where a parent's value already includes
  the rows under it, the column also says
  [`isRolledUp`](#parents-that-include-the-rows-under-them).
- `writeCells` still writes to a locked cell, so your app can change what its
  user may not.

## Saving changes

The grid saves what the user changed by calling the `commit` of your data
source. One call has all the writes that wait in one level, of one kind: changed
cells, new rows or removals. A paste of 200 cells is therefore one call with 200
operations, and your server can save them in one request:

```ts
commit: async (path, operations) => {
  const answers = await saveOrders(operations); // one request for all of them
  return answers.map(
    (answer) =>
      answer.error
        ? { kind: "refused", reason: answer.error }
        : { kind: "saved" }, // for a new row also with `value: { node }`
  );
};
```

Return one result for each operation, in the same order:

- `saved`: the server has the change. If it stored another value than the user
  typed, return that too, as `value: { values }`.
- `refused`: the server turned the change down and did not save it. A refused
  change stays in its cell, which then has `aria-invalid`, until the user
  retries or cancels it.
- `unclear`: nobody knows whether the change was saved, for example because the
  connection was lost. The cell is marked, and the grid fetches the level again.

When `commit` throws, the grid marks every change of the call as `unclear`.

After a large paste, `writeCells` or `removeRows`, one call can have thousands
of operations. If your server takes fewer in one request, send them in parts.
Catch the error of a part that fails and return `unclear` for its changes,
because the results of the other parts are lost if `commit` throws.

If your server can only save one change in a request, use `commitEach`. It makes
the `commit` from a function that saves one change:

```ts
commit: commitEach(async (path, operation) => {
  const response = await saveOrder(operation);
  if (response.status === 422)
    return { kind: "refused", reason: response.message };
  return { kind: "saved" }; // for a new row also with `value: { node }`
});
```

`commitEach` sends the requests one after another, in order. When one of them
throws, that change alone is `unclear`, and the ones after it are still saved.
The same paste of 200 cells is then 200 requests. At 100 ms each they take 20
seconds, and the grid sends no other change until they are done. So save many
changes in one request where your server can.

## Cells that name another row

An order holds the id of its customer, and the user wants to read the customer's
name. A `foreignKey` or a `lookupValue` column shows the name, and its editor
finds a customer as the user types. The two differ only in how the name looks:
that of a `foreignKey` has the colour of a link.

The grid asks your lookup for the names and does not keep them. A lookup that
reads from a server keeps what it has read:

```tsx
const customers = new Map<unknown, LookupEntry>();
const listeners = new Set<() => void>();
const searches = new Map<string, Promise<LookupSearchPage>>();

const customerLookup: LookupSource = {
  valueLookup: {
    getEntryForValue: (value) => customers.get(value),
    async loadMissingEntries(values) {
      const missing = values.filter((value) => value && !customers.has(value));
      if (missing.length === 0) return;
      for (const { id, name } of await api.customersByIds(missing)) {
        customers.set(id, { value: id, label: name });
      }
      listeners.forEach((listener) => listener());
    },
    subscribeEntriesChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
  searchLookup: {
    search({ searchText = "", limit } = {}) {
      const known = searches.get(searchText);
      if (known) return known;
      const search = api.searchCustomers(searchText, limit).then((found) => {
        const entries = found.map(({ id, name }) => ({
          value: id,
          label: name,
        }));
        for (const entry of entries) {
          if (!customers.has(entry.value)) customers.set(entry.value, entry);
        }
        listeners.forEach((listener) => listener());
        return { entries };
      });
      search.catch(() => searches.delete(searchText));
      searches.set(searchText, search);
      return search;
    },
  },
};

foreignKey({
  id: "customer_id",
  name: "Customer",
  edit: "default",
  ...customerLookup,
});
```

- **The cells on screen ask for their names**, those drawn together in one call
  of `loadMissingEntries`. That holds for rows the user scrolls to, for rows in
  a detail level and for a value the user has just chosen. Until the name is
  there the cell shows the stored id in a faint colour, and so it does for an id
  that your server does not know.
- **`getEntryForValue` gives the same object until the entry changes.** One that
  makes a new object each time has React draw the cell without end. To rename a
  customer, put another object in the map and call the listeners.
- **Keep the names that a search finds**, as above. A customer the user picks
  then shows by name at once. Without that the cell shows the id until
  `loadMissingEntries` has answered.
- **A search answers the same text again from what it knows.** The editor asks
  for each text the user types, and a paste asks for each cell. Clear `searches`
  when your app adds or renames a customer.
- The editor's list says "Searching…" until the answer is there, "No results."
  when the search found nothing, and "Search failed." when its promise was
  rejected. The next letter searches again. Enter waits for the answer: it does
  nothing until there is a match. Tab before the answer keeps the old value.
- Leave out `searchLookup` where the user picks no customer. With
  `getLookupForRow` a row can have a search of its own, such as one for a parent
  that leaves out the row itself. An entry with `isDisabled` is listed and
  cannot be chosen.
- `renderEntry` draws an entry your way, in the cell and in the list.

The [orders with names from a server](../../examples/plain-vite/src/lookups.tsx)
have such a lookup in
[customer-lookup.ts](../../examples/plain-vite/src/customer-lookup.ts), and list
each request that it sends.

## What the user can select

Three options of `createGridRuntime` say what presses and keys work on. They are
for the whole grid, with the levels under its rows, and are fixed for the life
of the grid. They are not in the schema, so one schema can be an editable table
on one screen and a list to pick from on another.

| Option            | Values                                   | What it says                                                                                                                         |
| ----------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `interactionMode` | `"cell"`, the default, or `"row"`        | Whether the cursor is on a cell, or always on a [whole row](#a-list-of-whole-rows)                                                   |
| `rowSelection`    | `"multiple"`, the default, or `"single"` | How many [rows](#selected-rows) can be selected at once, in all levels together                                                      |
| `cellSelection`   | `"range"`, the default, or `"single"`    | Whether the user can highlight a [range of cells](#a-range-of-cells), or has the cursor's alone. Only with `interactionMode: "cell"` |

Two more choices differ from level to level, as orders can be opened and their
lines not, so they are in the schema: `options.areRowsSelectable` for
[whether its rows can be selected](#selected-rows), and
`options.activatesRowsOn` for [what opens a row](#opening-a-row). So is
`rowSelector`, for
[checkboxes or another control](#checkboxes-or-a-control-of-your-own) at the
start of each row.

Some grids, and what each needs:

| The grid                                                   | Options                                            | In the level                                                     |
| ---------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------- |
| A spreadsheet, in which rows are selected too              | none                                               | nothing                                                          |
| Cells that are edited one at a time, with no selection     | `cellSelection: "single"`                          | `options: { areRowsSelectable: false }`                          |
| A table with actions on many rows                          | none                                               | `rowSelector: rowCheckboxes`                                     |
| The same, where a press on a row opens it                  | none                                               | the same, and `options: { activatesRowsOn: ["press"] }`          |
| A table in which one row is picked while others are edited | `rowSelection: "single"`                           | `rowSelector: rowCheckboxes`                                     |
| A list to pick several rows from                           | `interactionMode: "row"`                           | `rowSelector: rowCheckboxes` too, if the list is used on a phone |
| A list to pick one row from                                | `interactionMode: "row"`, `rowSelection: "single"` | nothing                                                          |

The grid has no option for a panel beside it, because the panel is yours: show
in it the row of `topics.selectedRows()`, or that of `topics.cursor()` if it is
to follow the cursor from cell to cell.

## A range of cells

The user highlights a rectangle of cells of one level by dragging, with
Shift+press, or with Shift and an arrow, Home, End or page key. Ctrl with an
arrow goes to the end of the row or of the grid, and with Shift as well it
extends the range to there. On a Mac, Cmd+Up and Cmd+Down do the same, and
Cmd+Left and Cmd+Right stay the browser's Back and Forward. The cursor is at the
end that moves.

| Key or action             | What it does                                                         |
| ------------------------- | -------------------------------------------------------------------- |
| Delete, Backspace         | empties the cells of the range, or the cursor's cell                 |
| Type a value, press Enter | gives it to every cell of the range, when that is one column wide    |
| Escape                    | ends the range and keeps the cursor. A second one goes to your page. |

- Cells that the user cannot edit are left as they are, and so are the cells of
  a column with `isBackspaceCellClearDisabled: true` when cells are emptied.
- The changed cells are one write, and your data source gets one commit.
- Leaving an editor by a press or Tab saves its own cell only.
- A range ends with a press or a moving key without Shift, when the level is
  sorted, filtered or turned to another page, and when the row it began at is no
  longer listed. A refetch that still lists the row keeps it.
- `topics.cellRange()` gives the range: its `path`, the positions `from` and
  `to` of its rows (without `to`), and its `firstColId` and `lastColId`. Its
  columns run from the first to the last in the level's own column order. It is
  the cursor's cell when nothing is highlighted.
  `dispatch({ do: "extendRange", rowId, colId })` extends it from your code.
- A highlighted cell has `isInRange` in its view, and `data-in-range` and
  `aria-selected` in the DOM.
- While a range holds a number in a column of kind `number`, `currency` or
  `percentage`, a line under the level's last row shows "Sum" and the total
  under that column, in the column's own format. It adds up what the user
  highlighted, the rows out of view too, and counts every amount once. You write
  nothing for it, unless the rows of a tree include those under them: see
  [Parents that include the rows under them](#parents-that-include-the-rows-under-them).
- A group heading that shows a sum (`aggregate: "sum"`) counts, and its rows are
  passed over, so the sum is the same when the group is collapsed. A heading
  that shows another aggregate, such as an average, is not counted, and its rows
  are. So while such a group is collapsed, its rows are missing from the sum.
  Summary rows are never counted.
- The line stays at the bottom of the view while the level goes on below. In a
  level under a row it lies over what follows, so no row moves, and a press goes
  through it. Padding at the bottom of your own scrolling box leaves a gap below
  the line, so put that space inside the box. `--nua-grid-range-sum-height` and
  `--nua-grid-range-sum-background` change the line.
- Dragging does not scroll the list. Use Shift with a page key for a range
  longer than the view.
- With `cellSelection: "single"` there is no range. Shift then changes nothing
  about a press or a key that moves the cursor, a drag marks text as on any
  page, and `extendRange` is refused with `selectsOneCell`.
- A range holds loaded rows only, so in a list that comes in pages it stays on
  one page.

## Selected rows

The user selects rows that are apart from each other, and your app offers what
can be done with them, such as "Delete 3 rows":

```tsx
const selectedRows = useTopic(runtime, topics.selectedRows());
const removeSelected = () => {
  // `removeRows` takes the rows of one level.
  for (const path of new Set(selectedRows.map(levelPathOf)))
    runtime.dispatch({
      do: "removeRows",
      path,
      rowKeys: selectedRows
        .filter((rowId) => levelPathOf(rowId) === path)
        .map(rowKeyOf),
    });
};
```

| Key or press                                  | What it does                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| Ctrl+press or Cmd+press on a cell             | selects its row, or deselects it, and leaves the cursor where it is    |
| Ctrl+Shift+press or Cmd+Shift+press on a cell | selects every row from the last one selected to this one               |
| Shift+Space                                   | selects the rows of the range, or deselects them when all are selected |

- A row stays selected while the cursor moves, at a sort, at a refetch and when
  it is scrolled out of view. It is deselected when it is no longer listed, as
  after a filter, a page turn or the collapse of the row above it. So a selected
  row is always one that the user can scroll to.
- "Every row of the level" is every row listed, which with pages is those of the
  loaded page.
- A total, a group heading and the blank row cannot be selected.
- `topics.selectedRows()` gives the ids of the selected rows of every level,
  those of one level together and in listed order. A row's view has `isSelected`
  and `isSelectable`, and in the DOM a selected row has `data-row-selected` and
  `aria-selected`.
- `topics.selectedRowCount(null)` gives how many rows are selected, and
  `topics.selectedRowCount(path)` how many of one level. Use it where you show
  only the number, because `topics.selectedRows()` makes the whole list again at
  each change, which can be felt with 100,000 rows selected.
- `dispatch({ do: "setRowsSelected", rowIds, areSelected })` and
  `dispatch({ do: "setAllRowsSelected", path, areSelected })` select from your
  code. With `path: null` and `areSelected: false` the second deselects every
  row of the grid, for a button of yours: Escape deselects none.
- With `options: { areRowsSelectable: false }` no row of a level can be
  selected, by the user or from your code. Say so where your app has nothing to
  do with the rows, such as the lines of an order in a table that deletes the
  selected orders. A level does not have to say that its rows can be selected.
- A selected row is tinted with some of `--nua-accent`.
  `--nua-grid-row-selected-background` on the grid sets another colour.
- With `rowSelection: "single"` a row that is selected takes the place of the
  one before, in whichever level that was. The header has nothing to select
  every row with, and Shift selects no run. A command that would select several
  rows is refused with `selectsOneRow`.

### Checkboxes, or a control of your own

Without more, a row that is selected is only highlighted. Give the level
`rowSelector: rowCheckboxes` for a checkbox at the start of each row and one in
the header:

```tsx
import { rowCheckboxes } from "@nuagrid2/core/react";

const orders: LevelSchema = {
  name: "orders",
  rowSelector: rowCheckboxes,
  // …
};
```

| Press                    | What it does                                                            |
| ------------------------ | ----------------------------------------------------------------------- |
| On a row's checkbox      | selects the row, or deselects it                                        |
| Shift+press on it        | selects every row from the last one selected to this one                |
| On the header's checkbox | selects every row of the level, or deselects them when all are selected |

To have something else there, draw it yourself. The grid takes the press,
anywhere in the cell, so your control needs no handler and only shows what is
selected:

```tsx
const rowStars: RowSelector = {
  renderInRow: ({ row, isSelected }) => (
    <Star
      aria-label={`Select ${row.values.customer}`}
      fill={isSelected ? "gold" : "none"}
    />
  ),
  // Omitted: nothing is drawn in the header. `selected` is "none", "some" or "all".
  renderInHeader: ({ selected }) => (
    <Star fill={selected === "all" ? "gold" : "none"} />
  ),
};
```

- Give a button or an input in it `tabIndex={-1}`, because the grid is one tab
  stop.
- It is drawn only in rows that can be selected, and stays in view when the
  columns scroll sideways. `--nua-row-header-column-width` is its width.
- `--nua-checkbox-color`, `--nua-checkbox-border-color` and
  `--nua-checkbox-check-color` change the colours of the checkboxes.

### A list of whole rows

Some lists are there to pick rows from, and nobody edits a cell in them, such as
a list beside a panel that shows the picked row. Create such a grid with
`interactionMode: "row"`:

```tsx
createGridRuntime({ schema, dataSource, interactionMode: "row" });
```

The cursor is then always on a row, and a press or a key that moves it selects
the row too. Your panel reads `topics.selectedRows()`, and follows.

| Key or press                                                                                      | What it does                                                        |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Press on a row, Up, Down, Page Up, Page Down, Ctrl+Home, Ctrl+End, Ctrl+Up, Ctrl+Down, Tab        | selects the row that the cursor comes to, and no other              |
| Shift+press, Shift with Up, Down, Page Up or Page Down, and Ctrl+Shift with Home, End, Up or Down | selects the run from where it began to the cursor, and no other row |
| Ctrl+press or Cmd+press on a row, or a press on its checkbox                                      | selects or deselects the row, and leaves the others as they are     |
| Shift+Space                                                                                       | the same, for the cursor's row                                      |
| Ctrl+C, and "Copy" in the menu                                                                    | copies the selected rows, with every column                         |

- It is for the whole grid, with the levels under its rows. No cell can be
  edited, highlighted or pasted into, whatever its column says.
- The checkboxes are still yours to ask for with `rowSelector: rowCheckboxes`.
  They show that several rows can be picked, and on a phone they are the only
  way to.
- With `rowSelection: "single"` as well, Shift does nothing more, and Ctrl+press
  on another row selects that one in place of the first.
- `moveCursor` and `focusRow` from your code only move the cursor. Dispatch
  `setRowsSelected` as well when the row is to be selected.

## Copy and paste

Copy puts the cells of the range, or the cursor's cell, on the clipboard as the
tab-separated text that spreadsheets use. Paste reads such text from the
clipboard and writes it to the rows that are there, from the top left corner of
the range.

```tsx
<NuagridRoot
  onPasted={({ cells, skipped }) =>
    showMessage(`${cells.length} pasted, ${skipped.length} skipped`)
  }
/>
```

- **Pass `onPasted`.** Without it the user is not told of text that did not go
  in. Each entry of `skipped` has the `text`, the `rowId` and `colId` it was
  for, and `why`: `"notEditable"`, `"notParsed"` when the column's `parseText`
  cannot read it, or `"noCell"`.
- An empty field empties its cell. In a column with
  `isBackspaceCellClearDisabled: true` it is skipped as `"notParsed"`.
- A paste that begins on the blank row fills it in with its first line, and the
  row is saved as one that was typed: when the cursor leaves it.
- A paste adds no other rows. Lines below the last row are skipped as
  `"noCell"`, and so is a line that reaches the blank row from above. In a list
  that comes in pages the last row is that of the page on screen, also when
  there is a next page.
- A block that fits the range a whole number of times both ways fills it: one
  value goes into every cell. Any other block is written once.
- Every row takes up a line, whatever its kind. A line on a subtotal is skipped,
  and the lines after it are still on their own rows.
- The pasted cells are one write, and your data source gets one commit.
- A copy gives each value as plain text, such as `1250` for a cell that shows
  `1,250.00`. A percentage is written as `40%`, and a choice or a lookup as its
  label. A column's `copy` gives something else.
- A number or a date is read as its column's editor reads it. Text that a
  spreadsheet has formatted, such as `$1,250.00` or `8/23/2026`, is skipped as
  `"notParsed"`, unless the column is given a `parse` that reads it.
- A lookup searches for each pasted text and takes the one entry whose label is
  exactly that text. When two entries have it, the text is skipped as
  `"notParsed"`, because the grid cannot tell which was meant. It is skipped too
  when the search fails, and when the entry is not among the 50 that the grid
  asks for.
- A column of your own can ask a server as well: its `parseText` may return a
  promise. The paste is written once every cell of it has its answer, to the
  cells that were chosen when the user pasted, and `onPasted` is called then.
- In an open editor, and where the user has marked text in the cursor's cell,
  copy is the browser's own. So is paste in an editor.
- A browser gives a page its clipboard for a copy only over `https` or on
  `localhost`. A copy that fails goes to the `error` listeners.

For a copy or a paste of your own, `textOfCells` writes the text and
`rowsOfText` reads it. `placePaste(runtime, rowsOfText(text))` matches it to
cells and writes nothing: it gives a promise of the `path`, `cells` and
`skipped`, and you hand the cells you want to `writeCells(path, cells)`. It is
`null` when the text is empty or the cursor is on no cell.

## The menu of a cell

A right click on a cell opens a menu with **Copy** and **Copy with headers**.
Copy gives what Ctrl+C gives. Copy with headers gives the same text with a line
of the columns' names above it. You write nothing for them.

`renderCellMenuItems` draws your own items below them:

```tsx
<NuagridRoot
  renderCellMenuItems={({ path, row }) =>
    row.kind === "record" ? (
      <>
        <GridMenuSeparator />
        <GridMenuLinkItem href={`/journals/${row.values.journalId}`}>
          Open journal
        </GridMenuLinkItem>
        <GridMenuItem
          onClick={() => runtime.removeRows(path, [row.source.rowKey])}
        >
          Delete
        </GridMenuItem>
      </>
    ) : null
  }
/>
```

- It is called when the menu opens, with the `path`, the `row` and the `column`
  of the cell under the pointer. Look at `row.kind`: a subtotal or the blank row
  has the menu too.
- Draw the items with `GridMenuItem`, `GridMenuLinkItem` and
  `GridMenuSeparator`. An item of another Base UI menu throws here, because it
  looks for its own menu.
- `GridMenuLinkItem` is an `<a>` and takes what an `<a>` takes. A middle click
  or a click with Ctrl opens it in a tab.
- A right click in the range keeps the range. On any other cell it moves the
  cursor there first, so an open edit is saved. When the text in the open editor
  cannot be read, the cursor stays and no menu opens.
- The menu opens with the keyboard as well, with the menu key or Shift+F10.
- On a header, on a checkbox and in an open editor the browser's own menu opens.
  It also does where a finger is held on a cell, which is how text is marked on
  a phone. Give a phone another way to what your items do.

## Opening links and rows

The user can open what a cell names, such as a customer, and can open a row,
such as an order. Your app shows the page for each, because the grid only says
what was opened.

Enter does the first of these that applies to the cursor's cell:

| Enter                                    | When                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Opens the editor                         | The user can edit the cell, and its column opens on Enter                                           |
| Runs the cell's action                   | The column has an `activation`, and it is available on this row                                     |
| Expands or collapses the row             | The cell draws the expand arrow and there is something under the row, or the row is a group heading |
| Opens the row                            | The level's `activatesRowsOn` includes `"enter"`, and the row is a saved record                     |
| Nothing, and the key is left to the page | None of these applies                                                                               |

Space expands or collapses the row in the column with the expand arrow, and a
group heading in any column. Elsewhere it runs the cell's action, also on a cell
that Enter edits.

### A link in a cell

You draw the link in `renderCell`, and the browser follows it when the user
presses it. For the keyboard, give the column an `activation` that opens the
same page:

```tsx
text({
  id: "customer",
  name: "Customer",
  edit: "none",
  activation: {
    canActivate: (row) => row.values.customerId != null,
    run: ({ row }) => openCustomer(row.values.customerId),
  },
  renderCell: ({ row, defaultContent }) =>
    row.values.customerId == null ? (
      defaultContent
    ) : (
      <a
        href={`/customers/${row.values.customerId}`}
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
      >
        {defaultContent}
      </a>
    ),
});
```

- `tabIndex={-1}` takes the link out of the tab order, so the grid stays one tab
  stop. `onMouseDown` with `preventDefault` keeps focus on the cell when the
  user presses the link, so the keys still work there afterwards.
- `canActivate` says which rows have the action. It may read only the row it is
  given. Where it says no, Enter goes on to the next line of the table. Without
  `canActivate`, every record and new row has the action, and so does the blank
  row. A heading and a total never have it.
- `run` is given `{ value, row, path }`. The grid calls it while the key is
  being handled, so it may open a browser tab. What it throws or rejects with
  goes to the `error` listeners.
- On a cell that the user can edit, Enter edits and Space runs the action. To
  run the action with Enter there too, leave `"enter"` out of `edit.startsOn`.
  In the column with the expand arrow, Space is for the arrow on every row, so
  Enter is the only key that can run the action there.

### Opening a row

A level says how the user opens its rows, and the runtime tells you which row
was opened:

```tsx
orders: {
  name: "orders",
  options: { activatesRowsOn: ["enter", "press"] },
  // …
}

runtime.on("rowActivated", ({ row }) => openOrder(rowKeyOf(row.id)));
```

- `activatesRowsOn` is for one level, so orders can open while their lines do
  not. Without it, neither Enter nor a press opens a row of the level.
- **Add a `rowActivated` listener.** Without one, nothing happens when the user
  opens a row.
- A press opens the row when the button is released on a cell. It does not open
  the row when it is on a link, a button or a form control, when a modifier key
  is held, when an editor is open at the release, or when text in the cell was
  marked. The first press of a double press opens the row, and so does a press
  on another cell that ends an edit. So leave out `"press"` where users mostly
  edit the list with the mouse.
- A heading, a total and a new row that is not saved cannot be opened.
- `dispatch({ do: "activateRow", rowId })` opens a row from your code, such as
  from a menu. It works in every level, whatever `activatesRowsOn` says, and
  saves an open edit first. It is refused with `notActivatable` for a row that
  cannot be opened.

### Opening a row in a list that is edited

Where every cell can be edited, Enter edits, so it does not open the row. Give
the row a column with an action instead:

```tsx
text({
  id: "open",
  name: "Open",
  edit: "none",
  activation: {
    canActivate: (row) => row.kind !== "draft",
    run: ({ row }) => openOrder(rowKeyOf(row.id)),
  },
  renderCell: ({ row }) =>
    row.kind === "draft" ? null : (
      <a
        href={`/orders/${rowKeyOf(row.id)}`}
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
      >
        Open
      </a>
    ),
});
```

The grid has no key that opens the row from every cell. You can add one of your
own with `interceptKey` and the command `activateRow`. This one is Ctrl+Enter,
or Cmd+Enter on a Mac:

```tsx
<NuagridRoot
  interceptKey={({ key, hasControl, hasMeta, location }) => {
    if (key !== "Enter" || !(hasControl || hasMeta)) return;
    if (location.at === "none") return;
    runtime.dispatch({ do: "activateRow", rowId: location.rowId });
    return "consumed";
  }}
/>
```

`interceptKey` is not asked about a key pressed in an open editor. The command
opens rows of every level, so if your lines have no page, look at the `path`
that the `rowActivated` listener is given.

The [list of orders to read](../../examples/plain-vite/src/open.tsx) opens
orders, and customers from their links.

## Going to a row

A page that was opened for one order, or that has just saved a new account,
shows that row with `focusRow`:

```ts
const reply = await runtime.focusRow(createEntityRowId(accountsPath, "1042"));
if (reply.ok && reply.outcome !== "found") showMessage("Not in this list");
```

The row may be hidden: the grid expands the rows above it. It may be in a detail
level that was never opened: the grid expands the row above and waits for the
rows. You can also call it before the first rows have come. The cursor then goes
to the row, in the column that it was last in on that level. To choose the
column, as for a cell that a check of yours found wrong, name it:

```ts
await runtime.focusRow(rowId, { colId: "amount" });
```

| `outcome`      | What it means                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------- |
| `"found"`      | The cursor is on the row                                                                          |
| `"notThere"`   | The level is loaded whole, and the row is not in it                                               |
| `"cannotFind"` | The level comes in pages, and the row is not on this one                                          |
| `"failed"`     | The rows that it waited for could not be fetched, or the row cannot have the cursor               |
| `"cancelled"`  | The user moved the cursor first, or the level got another query, or you called `cancelFocusRow()` |
| `"disposed"`   | The grid was disposed first                                                                       |

- The grid looks among the rows it has, and never searches for one. It turns no
  page and clears no filter. Where you know the page,
  `await setPage(path, page)` first, and where a filter may hide the row,
  `await setQuery(path, query)`.
- After your own save, `await refetchImmediate(path)` first, so that the rows
  have the new one.
- `focusRow(rowId, { focus: "keep" })` leaves keyboard focus where it is, for a
  field that the user types in beside the grid.
- `dispatch({ do: "moveCursor", to: { rowId, colId } })` moves the cursor only
  to a row that is listed already. It expands nothing, and is refused for a
  hidden row.

## New rows and removes

A level takes new rows when its schema has `options: { canCreateDrafts: true }`
and its data source can write it (`canWrite` in `levelAbilities`, true when the
source has a `commit`). A blank row then stands below its rows, and above a
total that ends them. Typing in it makes a new row, which is saved when the user
goes to another row, and a fresh blank row takes its place.

In a list that comes in pages, the new rows are at the end of the list: the
blank row and the rows that are not saved yet are listed on the last page only.
There is one exception. When a save fills the last page, they stay while the
cursor is on one of them, so that someone who adds rows one after another can
type on. A new row whose save failed is in the list of failed saves on every
page.

A host does the same with three methods. `path` is a level's path, and
`levelPathOf(rowId)` and `rowKeyOf(rowId)` give the path and key of a row's id.

```ts
const added = grid.addDraft(path, { customer: "Northwind" });
if (added.ok) {
  const saved = await grid.submitDraft(path, rowKeyOf(added.rowId!));
  // { ok: true, outcome: "saved" }, or { ok: false, refusal }
}
const removed = await grid.removeRows(path, ["17", "18"]);
// { ok: true, outcome: ["saved", "refused"] }, one for each row
```

- On a page that is not the last, `addDraft` is refused with `notWritable`, as
  the new row could not be shown there. So a page with an Add button first turns
  to the last page: `await runtime.setPage(path, { number: pageCount })`. The
  `page` in the view of `topics.level(path)` has the `pageCount`.
- `addDraft` adds a row that is not sent until `submitDraft`. Its values may
  include one that no column shows, such as a parent's key: the data source is
  given it with the others.
- The outcome is `saved`, `refused` or `unclear` as the data source answered,
  `cancelled` when a new row was removed before it was sent, or `disposed` when
  the grid was first.
- A row that is being saved or removed is read-only until the answer, and a
  command on it is refused with `rowBeingSaved`. A row leaves the grid once the
  data source has removed it, and not before.
- A refresh may leave out the row that the cursor is on, as under a filter that
  the row no longer passes. If a cell of the row can be edited, it stays until
  the cursor leaves it, so typing goes on in the same row. After a new query or
  a page turn it stays only while an editor is open on it. Otherwise the cursor
  goes to the first row of the new answer, or to its last row after a turn to an
  earlier page. `isListedForCursor` in the row's view, and
  `data-listed-for-cursor` in the DOM, mark it.

The data source makes the key of a new row. Its `commit`
([Saving changes](#saving-changes)) gets `{ kind: "insert", values }`, without a
key, and must answer with the row as it now has it:
`{ kind: "saved", value: { node } }`. Until then the row has a key of the grid's
own, so its id changes when it is saved, and the cursor goes along.
`createInMemoryDataSource(rows, { createRowKey })` makes keys with your
function, or counts its own without one.

A row that was not saved or removed stays, marked with the reason, until
`retryWrite` or `cancelWrite`. It may be in a level that is closed by then, so a
page that saves should mount the list of all failed saves, which has both for
each. The grid draws none by itself:

```tsx
<FailedWritesList runtime={runtime} />
```

A page that wants another list makes it from `topics.failedWrites()`, where
`kind` says whether a cell (`set`), a new row (`insert`) or a remove failed.

## Rows under rows

The rows of a level can be a tree, as in a chart of accounts. The data source
gives them in order, each with its `depth`, a whole number from 0: the deeper
rows that follow a row are under it. `layOutByParentKey` makes this of flat rows
that hold the key of their parent:

```ts
const flat = createInMemoryDataSource(accounts);
const tree: DataSource = {
  ...flat,
  fetch: (request) => ({
    nodes: layOutByParentKey(flat.fetch(request).nodes, "parent_id"),
  }),
};
```

- A row without a parent, or whose parent is not among the rows, stands at the
  top. Rows under one another in a loop throw, so the fetch fails: the level
  shows the error and keeps the rows it had.
- `fetch` is asked for the rows of every level. Where there are more than one,
  lay out only those that are a tree.
- Filter and sort first, and lay out last. A row filtered out of laid-out rows
  leaves those that were under it under the row before.
- A save can move a row, and the grid does not know parent keys. So a source of
  your own reports the level after each save it makes there, and the grid
  fetches it again. A save that you know moved no row needs no report. The
  in-memory source reports by itself.

```ts
const listeners = new Set<(change: OutsideRowsChange) => void>();
const accountsOfServer: DataSource = {
  fetch: async ({ path, query }, signal) => {
    const accounts = await fetchAccounts(path, query, signal);
    return { nodes: layOutByParentKey(accounts, "parent_id") };
  },
  commit: async (path, operations) => {
    const results = await saveAccounts(operations); // one for each operation
    // Not before the save is made: a fetch would read the old rows.
    for (const listener of listeners) listener({ path });
    return results;
  },
  subscribeRowsChanged: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
```

In the grid, `addExpansionControl(column)` names the column that draws the
control and stands further in with the depth. The control, and Space on its
cell, hide and list the rows under a row that has any, and open the detail
levels of a row that has none.

- `{ do: "setRowExpanded", rowId, isExpanded }` does it for one row and
  `{ do: "setAllRowsExpanded", path, areExpanded }` for a level, or for every
  level with `path: null`. Rows start expanded, unless `createGridRuntime` is
  given `areRowsExpandedByDefault: false`. Detail levels start hidden, unless it
  is given `areDetailsExpandedByDefault: true`. A level that is to start
  otherwise than the grid has the same field in its own `options`, such as
  `options: { areDetailsExpandedByDefault: false }` for a long level in a report
  that is otherwise open.
- The control stands at the end of the cell. The CSS variable
  `--nua-grid-expand-chevron-order: -1`, set on a box around the grid, puts it
  before the content. `--nua-tree-indent` is how far in each step stands.
- A row has the control for its detail levels unless its data source says that
  they have no rows, with `canExpandDetails: false` on the node. A report that
  is loaded whole can write `canExpandDetails: accounts.length > 0`. Leave the
  field out when the source does not know, and where the user can add the first
  row under the row: without the control nobody can reach the blank row there.
- A search that matches "Savings" also returns the accounts above it, so that it
  stands in its place. Write `isListedOnlyForSearchResultDescendant: true` on
  those that did not match themselves, because only the data source knows which
  did. The grid mutes them, so that they do not look like results, and expands
  them when the rows of a new search arrive, so that "Savings" is not hidden
  under a collapsed row. If the user then collapses one, fetching the same
  search again leaves it collapsed. The color is the CSS variable
  `--nua-grid-listed-only-for-search-result-descendant-color`, and the rows have
  `data-listed-only-for-search-result-descendant` in the DOM.
- "Add child" is `addDraft(path, { parent_id: rowKeyOf(row.id) })`. The new row
  stands below the level's rows until it is saved, and then under its parent.
- `removeRows` removes only the rows it names, so name those under a row too if
  they are to go with it.

The [chart of accounts](../../examples/plain-vite/src/accounts.tsx) does all of
this.

## Rows in groups

`layOutByGroups` puts flat rows under headings, by the values of one column or
more, the outermost first:

```ts
const { columns } = schema.levels.orders;
const status = columns.find(({ id }) => id === "status")!;
const grouped: DataSource = {
  ...flat,
  fetch: (request) => {
    const { nodes } = flat.fetch(request);
    // The lines of an order are another level, with no status to group by.
    return levelNameOf(request.path) === "orders"
      ? { nodes: layOutByGroups(nodes, [status], columns) }
      : { nodes };
  },
};
```

What is said above of trees holds for groups too: lay out only the levels that
are in groups, filter and sort first, report the level after each save, and
expand and collapse with the same commands. An order whose status is saved goes
to its new group, and the cursor and an open editor go with it, also into a
group that is collapsed.

- A heading shows its label and the count of its rows in the column named by
  `addExpansionControl`. Enter and Space toggle it on any of its cells.
- It shows totals in the columns that have an `aggregate` (`"sum"`, `"average"`,
  `"min"`, `"max"`, `"count"` or a function). The third argument says which
  columns to look at, so pass the level's. A total is drawn by the column's
  `renderCell`, which is not called where a heading has no total.
- A column's `group` says how its values make groups: `getKey` for a part of the
  value, such as the month of a date, `formatLabel` for the text and `compare`
  for the order. Rows with no value come last, under "(Blank)".
- To let the user choose the grouping, keep it in the query, as a field of your
  own: `setQuery(path, { ...query, grouping: "channel" })`. `fetch` reads
  `request.query.grouping` and groups by that column, or by none with `[]`. The
  cursor stays on its row, and open detail levels stay open. The type of a field
  of your own is `unknown`, so `fetch` narrows it.
- A source that groups by itself answers with headings of its own: nodes with
  `kind: "group-header"`, a `group` with `colId`, `key`, `label` and `count`,
  and the totals in `values`, each followed by its rows one `depth` further in.

The [orders in groups](../../examples/plain-vite/src/groups.tsx) do this.

## Totals

`appendTotalRow` adds a total below the rows of a level. It totals the columns
that have an `aggregate`, and `values` has the rest of the row, such as its
label:

```ts
const { columns } = schema.levels.orders;
const totalRow = {
  rowKey: "total",
  levelName: "orders",
  values: { number: "Total" },
};
const totalled: DataSource = {
  ...flat,
  fetch: (request) => {
    const { nodes } = flat.fetch(request);
    return levelNameOf(request.path) === "orders"
      ? { nodes: appendTotalRow(nodes, columns, totalRow) }
      : { nodes };
  },
};
```

- Call it last, after `layOutByGroups` or `layOutByParentKey`, which would lay
  out the total as one of the rows. It does not count headings or other summary
  rows. Where a parent's value includes the rows under it, the column has to
  [say so](#parents-that-include-the-rows-under-them).
- In a list that comes in pages, cut the page first, and the total counts that
  page. Give the total a row key of its page, such as `page-total-3`, so that
  the cursor goes to the first row of the next page and not to its total.
  [Totals and groups on a page](../../docs/data-sources.md#totals-and-groups-on-a-page)
  has the total of the whole list.
- The total stays below the new rows and the blank row. It counts a new row or
  an edit once that is saved and the level is fetched again, so a source of your
  own reports the level after each save, as for groups.
- Do not keep a total among the rows given to `createInMemoryDataSource`. It
  does not work the total out again, and adds new rows below it.
- A source that totals by itself, or has an opening or a closing balance,
  answers with nodes of `kind: "summary"`. Those at depth 0 that end the level
  stay below its new rows. Any other stays where the source put it.
- The cursor can be on a cell of a summary row. The row cannot be edited or
  removed, and `renderCell` is not called for a cell that has no value.
- `--nua-grid-summary-row-border` and `--nua-grid-summary-row-weight` set the
  line above the row and the weight of its text. A row's `variant` is its
  `data-row-variant`, for a style of your own.

The [orders and their lines](../../examples/plain-vite/src/order-totals.ts) and
the [orders in groups](../../examples/plain-vite/src/groups.tsx) end in totals.

## Parents that include the rows under them

In a tree of tasks, the hours of a parent are the sum of the tasks under it. The
column says so with `isRolledUp`, and locks the parent's cell with `canEdit`:

```ts
number({
  id: "hours",
  name: "Hours",
  isRolledUp: true,
  edit: { canEdit: (row) => !row.values.isParent },
});
```

- The sum of the highlighted cells counts a parent's value and passes over the
  rows under it. Costs 30 stands over Travel 10 and Meals 20, beside Rent 1,200.
  With all four highlighted the sum is 1,230, because the 30 already includes
  Travel and Meals.
- The sum is the same when Costs is collapsed.
- With only Travel and Meals highlighted, the sum is 30, because those rows are
  added when the parent is not in the range.
- `appendTotalRow` leaves out the value of a row that has rows under it. So an
  average or a count is that of the tasks, without their parents.
- Your data source still works out the parent's value. The grid does not add up
  the rows under it, and does not check that they make that value.
- `isRolledUp` locks nothing, which is why the column has a `canEdit` too.
- It is for rows of the same level. An order's total of its lines, in a detail
  level, is not rolled up, because the totals of several orders do add up.

## Blank lines and banners

A row of `kind: "static"` is there to be looked at, such as a blank line or a
banner. The user cannot interact with it:

```ts
const nodes: RowNode[] = [
  {
    rowKey: "banner",
    levelName: "accounts",
    kind: "static",
    values: { name: "Direct expenses" },
  },
  {
    rowKey: "purchase",
    levelName: "accounts",
    values: { name: "Purchase", amount: 45500 },
  },
  { rowKey: "gap", levelName: "accounts", kind: "static", values: {} },
];
```

- The cursor passes over it, on a cell and on a whole row, and a press leaves
  the cursor where it is. It cannot be selected, edited, opened or removed. For
  a figure that a user may want to copy, such as a total, use `kind: "summary"`.
- It draws a cell only where it has a value. Text stands in one column, and is
  cut off where the column ends.
- At depth 0 at the end of a level it stays below the new rows, as a total does.
  A sort or a filter of `createInMemoryDataSource` leaves those above all other
  rows on top and puts the rest at the bottom.
- It looks like an empty record. Style it by its `variant`, which is its
  `data-row-variant`.
- Someone who uses a screen reader and the arrow keys may not hear it, so put
  nothing there that they need in order to read the figures.

## Development

From the repository root:

```sh
pnpm dev         # Vite library build in watch mode, and the plain Vite example
pnpm build       # dist/ with JS, .d.ts and index.css
pnpm test        # Vitest unit and DOM tests
pnpm test:fc     # fast-check property suites (*.fc.test.ts)
pnpm typecheck
pnpm bench
```

The package has a private `nuagrid2:source` export condition. In dev, tests and
linked apps read `src/` through it; published consumers get `dist/`.
