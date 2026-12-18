# @strata/core

A data grid whose rows can have further levels of rows under them, such as
orders and their lines. The grid's state and behaviour are in a runtime that
does not depend on React; the React components draw it.

| Entry | What it exports |
| --- | --- |
| `@strata/core` | The runtime, data sources, node tables, topics, and the types around them. Imports no React and no CSS, so it also runs in Node |
| `@strata/core/react` | `<Grid>`, the column presets and the hooks, and the parts of the runtime a React host uses |
| `@strata/core/index.css` | The stylesheet |

## With React

```tsx
import { createInMemoryDataSource, Grid, number, text, type GridSchema } from "@strata/core/react";
import "@strata/core/index.css";

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [text({ id: "customer", name: "Customer" }), number({ id: "total", name: "Total" })],
    },
  },
};

const orders = createInMemoryDataSource([
  { rowKey: "1", levelName: "orders", values: { customer: "Northwind", total: 400 } },
]);

export function Orders() {
  return <Grid schema={schema} dataSource={orders} />;
}
```

A page that shows date or timestamp columns must call `setDisplayTimeZone` once,
before the first grid renders.

## Without React

```ts
import { createGridRuntime, createInMemoryDataSource, rowCount, rowsBetween, topics } from "@strata/core";

const grid = createGridRuntime({
  schema: {
    rootLevel: "orders",
    levels: { orders: { columns: [{ id: "customer" }], childLevels: [] } },
  },
  dataSource: createInMemoryDataSource([
    { rowKey: "1", levelName: "orders", values: { customer: "Northwind" } },
  ]),
});

const { rootLevelId } = grid.read(topics.grid());
const rows = grid.read(topics.listedRows(rootLevelId))!;
console.log(rowsBetween(rows, 0, rowCount(rows)).map((row) => row.values.customer));

grid.dispose();
```

- `dispatch` runs a command: `setDetailsExpanded`, `refetch` or `dispose`. It
  returns `{ ok: true }`, or a refusal that says why the command did not apply.
- `read` returns the current view of a topic, such as a level, a row or a cell.
- `subscribe` calls a listener when the view of one topic changes.
- `batch` calls each listener at most once for all the changes made in it.

[`examples/node/orders.ts`](../../examples/node/orders.ts) uses each of these,
with sorted rows and rows fetched from a server.

## Not implemented yet

The cursor, cell editing and row selection. Every row of an open level is
drawn: there is no virtualization.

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
