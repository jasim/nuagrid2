# Plain Vite example

A minimal Vite + React app that renders the `@nuagrid2/core/react` stub.

```sh
pnpm dev            # from the repository root; library watch + this app with HMR
pnpm example:dev    # only this app; reads packages/core/src
pnpm example:build  # builds the package, then this app against dist/
pnpm example:scale  # builds both, and opens the scale page
```

The first page shows orders with their lines as levels under them. The orders
come five to a page, with the grid's pager under the grid, and the headers of
the orders and of the lines sort. The lines of an order end in a total, and
`src/order-totals.ts` keeps it and the order's own total up to date when a line
is saved. Above the grid, a button deletes the selected orders, and a line says
how many cells the last paste wrote and how many it skipped. The ship date of a
shipped order is locked. The page of groups (`groups.html`) shows the same
orders under headings, laid out by `layOutByGroups` in `src/groups.tsx`: by
status, by channel, by both, or by neither, with a grand total below them. An
order whose status is changed goes to its new group. The grouping is a field of
the orders' query, so the page sets it with `runtime.setQuery`. The page of
orders in pages (`pages.html`) shows 77 orders, ten at a time. Its headers sort,
and `src/pages.tsx` shows how a page draws a search field of its own, places the
grid's pager, and cuts a page out of the orders that match. The chart of
accounts (`accounts.html`) shows rows under rows of one level: flat accounts in
memory, laid out by `layOutByParentKey` in `src/account-rows.ts`. Accounts can
be collapsed, given another parent, added as a child and removed. In the list of
orders to read (`open.html`), Enter or a press opens an order, or the customer
that its link names. `src/open.tsx` shows what the schema and the page say for
this. The page of ways to select rows (`selection.html`) shows the highlight
alone, checkboxes, a control that the page draws itself, and a list of whole
rows.

The scale page (`scale.html`) draws as many rows, columns and nested levels as
you ask for, with every row mounted or only the rows in view, and shows what
they cost. [docs/measuring.md](../../docs/measuring.md) walks through it.
