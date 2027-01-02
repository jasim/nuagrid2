# Plain Vite example: the playground

A Vite + React app that shows what the grid of `@nuagrid2/core/react` does, one
page for each subject.

```sh
pnpm dev            # from the repository root; library watch + this app with HMR
pnpm example:dev    # only this app; reads packages/core/src
pnpm example:build  # builds the package, then this app against dist/
pnpm example:scale  # builds both, and opens the scale page
```

## The pages

Every page links to all the others, and most say under the grid what to try.

**Rows and levels**

- **Orders and their lines** (`index.html`, `src/App.tsx`): the lines of an
  order are a level under it. The orders come five to a page, and the headers of
  both levels sort. `src/order-totals.ts` keeps the total of the lines and that
  of the order up to date when a line is saved. The ship date of a shipped order
  is locked. Below the grid stand what the grid tells the page, such as how many
  cells the last paste wrote, and the commands that the page sends to the grid.
- **First lines and a link** (`order-lines.html`, `src/order-lines.tsx`): each
  order has only its first three lines. The level has a `label`, and its
  `renderLabelLink` draws the link that opens all the lines of the order.
- **Orders in groups** (`groups.html`, `src/groups.tsx`): the orders under
  headings, laid out by `layOutByGroups`: by status, by channel, by both, or by
  neither, with a grand total below them. An order whose status is changed goes
  to its new group. The grouping is a field of the orders' query, so the page
  sets it with `runtime.setQuery`.
- **Chart of accounts** (`accounts.html`, `src/accounts.tsx`): rows under rows
  of one level. The accounts are flat in memory, and `src/account-rows.ts` lays
  them out with `layOutByParentKey`. They can be collapsed, given another
  parent, added as a child and removed.

**Finding and choosing**

- **Sort, search and pages** (`pages.html`, `src/pages.tsx`): 77 orders, ten at
  a time. The page draws a search field of its own, places the grid's pager, and
  cuts a page out of the orders that match.
- **Names from a server** (`lookups.html`, `src/lookups.tsx`): the orders hold
  the ids of their customers. `src/customer-lookup.ts` asks a slow server for
  the names on screen, for what the user types and for pasted names, and the
  page lists each request.
- **Ways to select rows** (`selection.html`, `src/selection.tsx`): the highlight
  alone, checkboxes, a control that the page draws itself, and a list of whole
  rows.
- **Opening rows and links** (`open.html`, `src/open.tsx`): Enter or a press
  opens an order, or the customer that its link names.

**Performance**

- **Very large grids** (`scale.html`, `src/scale.tsx`): draws as many rows,
  columns and nested levels as you ask for, with every row mounted or only the
  rows in view, and shows what they cost.
  [docs/measuring.md](../../docs/measuring.md) walks through it.

## Adding a page

Add the page to `src/examples.ts` with its title and summary. The navigation and
the build both read that list, so a page that is not in it is not built. Then
draw the page inside `ExamplePage` from `src/example-page.tsx`, with the grid in
a `Workbench`. Take colours from the grid's theme tokens (`--nua-*`), so that
the page follows the grid into dark mode.
