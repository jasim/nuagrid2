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
source has a `commit`). A blank row then stands below its rows. Typing in it
makes a new row, which is saved when the user goes to another row, and a fresh
blank row takes its place.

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

The data source makes the key of a new row. Its `commit` gets
`{ kind: "insert", values }`, without a key, and must answer with the row as it
now has it: `{ status: "saved", value: { node } }`. Until then the row has a key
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
