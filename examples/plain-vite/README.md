# Plain Vite example: the playground

A Vite and React playground demonstrating `@nuagrid2/core/react`, with one page
per feature area.

```sh
pnpm dev            # from the repository root; library watch + this app with HMR
pnpm example:dev    # only this app; reads packages/core/src
pnpm example:build  # builds the package, then this app against dist/
pnpm example:scale  # builds both, and opens the benchmark page
```

## Pages

Every page shares the same navigation, and most include a collapsible **What to
try on this page** disclosure below the grid.

**Rows and levels**

- **Orders and line items** (`index.html`, `src/App.tsx`): Paginated orders (5
  per page) with editable line items nested under each order. Column headers
  sort on both levels, `src/order-totals.ts` recalculates line and order totals
  on save, and the Ship by date of shipped orders is read-only. Below the grid
  are live status tables (cursor, saves, paste counts, fetches) and runtime
  command buttons.
- **Nested level links** (`order-lines.html`, `src/order-lines.tsx`): Each order
  shows only its first 3 line items inline. The child level sets `label` and
  `renderLabelLink` so users can open the full paginated list of line items for
  an order.
- **Grouped orders** (`groups.html`, `src/groups.tsx`): Orders grouped by
  status, channel, both, or neither using `layOutByGroups`, with a grand total
  row below. Editing an order's status moves it into the matching group, and the
  grouping choice is stored in the level query via `runtime.setQuery`.
- **Chart of accounts** (`accounts.html`, `src/accounts.tsx`): A single-level
  tree laid out from flat rows by `layOutByParentKey` in `src/account-rows.ts`.
  Branches can be expanded, accounts can be reparented or removed, and new child
  accounts can be drafted inline.

**Finding and choosing**

- **Sorting, search, and pagination** (`pages.html`, `src/pages.tsx`): 77 orders
  paginated 10 per page, with column sorting, an external search input, an
  optional per-page total row, and a toggleable `LevelPager`.
- **Server-backed lookups** (`lookups.html`, `src/lookups.tsx`): Orders store
  customer IDs while `src/customer-lookup.ts` batches visible ID lookups,
  searches as you type, and resolves pasted names against a simulated slow
  server. Server requests and paste results are shown in tables below the grid.
- **Row selection modes** (`selection.html`, `src/selection.tsx`): Compares four
  configurations on the same orders dataset: highlight only, `rowCheckboxes`, a
  custom single-select radio column, and `interactionMode: "row"`.
- **Row and link activation** (`open.html`, `src/open.tsx`): Clicking a row or
  pressing Enter opens the order, while clicking a customer link or pressing
  Enter on it opens that customer.

**Performance**

- **Large grid benchmarks** (`scale.html`, `src/scale.tsx`): Renders grids of
  configurable row, column, and nesting sizes with either all rows mounted or
  only visible rows mounted, and measures paint, keyboard, edit, and scroll
  timings. See [docs/measuring.md](../../docs/measuring.md) for details.

## Adding a page

Add the page to `src/examples.ts` with its `file`, `title`, and `summary`. Both
the navigation and `vite.config.ts` read that list, so a page omitted from it is
not built. Wrap the page in `ExamplePage` from `src/example-page.tsx`, place the
grid inside `Workbench`, and use the grid's `--nua-*` CSS custom properties so
the page follows light and dark themes automatically.
