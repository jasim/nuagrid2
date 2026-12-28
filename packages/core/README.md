# @strata/core

A data grid whose rows can have further levels of rows under them, such as
orders and their lines. The grid's state and behaviour are in a runtime that
does not depend on React; the React components draw it.

| Entry                    | What it exports                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `@strata/core`           | The runtime, data sources, node tables, topics, and the types around them. Imports no React and no CSS, so it also runs in Node |
| `@strata/core/react`     | `<NuagridRoot>`, which draws a runtime, the column presets and the hooks, and the parts of the runtime a React host uses        |
| `@strata/core/index.css` | The stylesheet                                                                                                                  |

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
} from "@strata/core/react";
import "@strata/core/index.css";

const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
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
} from "@strata/core";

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
- `writeCells` writes cells, which show the new values at once, and asks the
  data source to save them. A cell's `writeState` says that it is being saved,
  or was not, and why; `retryWrite` and `cancelWrite` act on one that was not.
  `topics.failedWrites()` lists those, also when their level is closed.
- `addDraft`, `submitDraft` and `removeRows` add and remove rows: see
  [New rows and removes](#new-rows-and-removes).
- `setRowExpanded` and `setAllRowsExpanded`, both commands, hide and list the
  rows under a row: see [Rows under rows](#rows-under-rows).
- `whenIdle` resolves once no fetch and no save is out.
- `on` calls a listener for an event: `cursorChanged`, `writeSaved`,
  `writeFailed`, `error` or `fault`. `reportError` hands an error of the host's
  own to the `error` listeners.
- `read` returns the current view of a topic, such as a level, a row or a cell.
- `subscribe` calls a listener when the view of one topic changes.
- `batch` calls each listener at most once for all the changes made in it.

[`examples/node/orders.ts`](../../examples/node/orders.ts) uses most of these,
with sorted rows and rows fetched from a server.

## New rows and removes

A level takes new rows when its schema has `options: { canCreateDrafts: true }`
and its data source can write it (`canWrite` in `levelAbilities`, true when the
source has a `commit`). A blank row then stands below its rows, and above a
total that ends them. Typing in it makes a new row, which is saved when the user
goes to another row, and a fresh blank row takes its place.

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

- `addDraft` adds a row that is not sent until `submitDraft`. Its values may
  include one that no column shows, such as a parent's key: the data source is
  given it with the others.
- The outcome is `saved`, `refused` or `unclear` as the data source answered,
  `cancelled` when a new row was removed before it was sent, or `disposed` when
  the grid was first.
- A row that is being saved or removed is read-only until the answer, and a
  command on it is refused with `rowBeingSaved`. A row leaves the grid once the
  data source has removed it, and not before.
- A fetch may leave out the row that the cursor is on, as under a filter that
  the row no longer passes. If a cell of the row can be edited, it stays until
  the cursor leaves it, so typing goes on in the same row. `isListedForCursor`
  in the row's view, and `data-listed-for-cursor` in the DOM, mark it.

The data source makes the key of a new row. Its `commit` gets
`{ kind: "insert", values }`, without a key, and must answer with the row as it
now has it: `{ kind: "saved", value: { node } }`. Until then the row has a key
of the grid's own, so its id changes when it is saved, and the cursor goes
along. `createInMemoryDataSource(rows, { createRowKey })` makes keys with your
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
  fetch: async ({ path }, signal) => ({
    nodes: layOutByParentKey(await fetchAccounts(path, signal), "parent_id"),
  }),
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
  given `areRowsExpandedByDefault: false`.
- The control stands at the end of the cell. The CSS variable
  `--nua-grid-expand-chevron-order: -1`, set on a box around the grid, puts it
  before the content. `--nua-tree-indent` is how far in each step stands.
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
- To change the grouping, let `fetch` group by another column, or by none with
  `[]`, and call `refetchWhenShown(path)`. The cursor stays on its row, and open
  detail levels stay open.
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
  out the total as one of the rows. It does not count headings, or other rows
  that hold totals already.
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

## Not implemented yet

Row selection, clearing a cell with Delete, and copy and paste. Every row of an
open level is drawn: there is no virtualization.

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

The package has a private `strata:source` export condition. In dev, tests and
linked apps read `src/` through it; published consumers get `dist/`.
