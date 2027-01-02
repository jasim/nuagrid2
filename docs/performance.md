# Performance, Efficiency, and Memory

Read this guide before changing state storage containers, transition hot paths,
change tracking, invalidation, or React topic subscriptions.

Before finalizing any change, check that it introduces no unnecessary work,
linear scans, redundant allocations, or unbounded retained memory.

Efficiency begins with avoiding unnecessary work and duplicate state before
reaching for micro-optimizations. Never add eager passes that scale with dataset
size—such as speculative validation, redundant scans, or upfront work for data
that is not open or visible. Store each fact once, derive views on demand, and
materialize only derived structures whose recomputation on every input would
otherwise scale with row or open-level count (such as arranged level rows or
active desired effects). Drop dead state promptly—state whose owner has ended,
cached snapshots with no active subscribers—so long sessions remain bounded in
memory.

Keep transition cost proportional to _what changed_, never to total grid size.
Moving the cursor or editing a cell must do small, bounded work whether the grid
holds ten rows or a hundred thousand, and one open detail level or a thousand. A
character typed in an editor wakes no topic: the grid keeps it, and only the
editor shows it. Use structurally shared persistent collections (`O(log32 n)`
path copies) and capture explicit change records during `transition` so
invalidation, notices, and effect reconciliation diff or visit only affected
entries rather than scanning all rows or levels.

One pass over a level's order is allowed where a row is saved into it or removed
from it. `NodeStorage.slotOrder` is one flat array of numbers, which an insert
or a remove copies, and that stays within a screen frame at a million rows. The
pass may not run once for each of many rows: rows that change together go in as
one `NodeTable.update`. The order was kept flat because one split into pieces
makes a save faster than anyone can notice, and helps neither trees and groups,
whose rows come as a new list, nor long lists, which are kept as pages. So the
answer to a commit is put in as one update as well: `DataSync` sends all waiting
writes of one kind in one level together, and `ListedRows.putSaved` takes all
the saves of a level at once.

The other pass allowed over a level's rows is the one that finds which of them
no collapsed row hides (`hideNodesUnderCollapsed`). It runs when a row is
collapsed or expanded, and when rows come, go or change depth, since any of
those can hide or list any number of rows. It may not run when only values
change, nor while every row of the level is set expanded: at a million rows it
takes tens of milliseconds, and saving a cell takes well under one. Collapsing a
row goes through no open level. The levels under the hidden rows stay as they
are, and are looked at when those rows are listed again.

The selected rows are kept by level (`SelectedRows`), and a transition goes
through those of a level only when that level lists its rows anew. Of every
other level with selected rows it asks once whether the level is still shown.
Without this, one step of a scroll past expanded orders cost the levels that
opened times the rows that were selected, which was 5 s with 100,000 orders
selected. For the same reason a header reads `topics.selectedRowCount(path)`,
the count of its own level. `topics.selectedRows()` is one list for the whole
grid, made again at each change, so the grid itself subscribes to it nowhere.

Keep rendering work proportional to _what is mounted and changed_. Separate
structural changes from value changes via granular, non-nesting topics (e.g.,
row sequence vs. row vs. cell) indexed by prefix so invalidation walks are
bounded by mounted viewport subscribers rather than total row count, and compare
cached snapshots field by field before waking listeners so unchanged views do
zero render work.

A grid created with `mountedRows: "reported"` mounts only the rows in view, and
nothing in a scroll may grow with the number of rows. This holds as long as each
part keeps only what is its own:

- **The core keeps two positions for each open level**, `from` and `to` of the
  mounted rows (`LevelRecord.mountedRows`), and the grid's option once. It knows
  no heights and no pixels, because those are the renderer's. Never put them in
  `GridState`.
- **React keeps a range and the heights for each mounted list.** `RowHeights`
  has the usual height of a row and of its details and, beside them, only the
  rows that were seen to differ. A list of 1,000,000 rows with one order
  expanded keeps these two heights and one row. An array with the height of
  every row would cost a pass over the list for each change.
- **`RowViewport` keeps how far a list that is too tall for a browser is ahead
  of the scroll box** (`tall-list.ts`), once for each grid, and the same for the
  cursor's row, which can be drawn away from its place. Both are 0 in any other
  grid.

What a step of a scroll may cost follows from that:

- **Finding the rows in view is a binary search** over the rows that differ. The
  rows between them all have the usual height, so nobody goes through them.
- **A report costs the rows that came and went.** `setMountedRows` compares two
  ranges, and opens, fetches or cancels only under the rows that are in only one
  of them. It must not visit the levels that stay open for rows that were
  scrolled past, because those become more for as long as the user scrolls.
- **A row that is mounted costs its cells.** Each cell has a listener of its
  own, so a step costs more with more columns, and the same with more rows.
  `BENCH_ONLY="A scroll" pnpm bench` measures this part without a page.
- **Many steps do nothing.** A list keeps its range until the view comes within
  five rows' height of the last mounted row, and then mounts ten rows' height
  beyond the view. A range that followed each scroll event would render at every
  step.

Two costs are outside this rule. After a sort or a filter, the first question
for a row's position builds an index of the list, once. The rows that differ are
put in order again when a height or the sequence changes, which costs by how
many of them the user has seen. In a list where many rows differ, this comes
back at each step that mounts new ones: it takes about 4 ms with 10,000 of them
and 44 ms with 100,000. A list that opens with a taller row, such as a total, is
of this kind, because the first mounted row gives the usual height.

The lines of an order that was scrolled past stay in memory, and there is no
limit on them. They are there at once when the user comes back. An order with
nine lines takes about 2.4 KB for this, beside the lines' own values.

Each `flushSync` of the grid renders the lists `MOST_PASSES` times at the most
(`row-viewport.ts`), and an event leads to a fixed small number of them. What is
still to be corrected goes on in the next frame. This only paces the drawing.
Send every render that a measurement asks for through `RowViewport.requestPass`,
because React takes the grid off the page after 50 renders in a row.

A column's width never depends on the text in its cells, because each row
carries its own copy of the level's column widths: a cell that changes lays out
its own row alone, and the rows still line up. Never give a column a width such
as `max-content`: it would also change with the rows that happen to be mounted.
A double press on a column's edge measures the text once and stores the width as
a number, as a drag does. Do not share the widths through `subgrid` either: with
thousands of rows mounted, one changed cell makes the browser lay out all of
them again. With a few dozen mounted the difference is negligible.

While a user drags a column's edge, each pointer move may render only the open
levels whose column is dragged. For example, dragging a column of the orders
must not render the lines of each order, because hundreds of orders can be
expanded. All widths are in one React context, and React renders every component
that reads a context when its value changes. So only the small `NestedGridLevel`
reads it, and passes each `GridLevel` the widths of its own columns. `GridLevel`
is memoized, so React skips it when those widths are the same object as before.
(The root `GridLevel` always renders during a drag, because its handlers need
the widths of all levels. Its rows do not.)

In a grid that mounts every row (`mountedRows: "all"`), the browser does not
style, lay out or paint the cells of the rows out of view, because each row has
`content-visibility: auto` (`grid.module.css`). Before this, 26,000 mounted
cells made a key press take 32 ms to show, and each step of a drag in a level
with 2,560 rows took 330 ms. `content-visibility: auto` also cuts off whatever a
cell draws outside its row. A popup that opens from a cell must therefore be
drawn in a portal. The row with the open editor is the exception and is not cut
off.

Do not put a `transform` on an element that every row, cell or header cell has.
Chrome paints each element that has a transform as a separate piece, and sorts
all the pieces into layers at every repaint, even if only one cell changed. The
line on the edge of each header cell once had a transform. On a page with 5,640
of these lines, moving the pointer to the next cell took 42 ms longer.

Defer low-level layout optimizations—such as denser memory layouts or
specialized inner containers—until justified by benchmarks (`pnpm bench`). Hide
internal storage behind module boundaries so representations can be swapped
locally later without touching callers.

For the same reason, keep `LevelPath` on `JSON.stringify`/`JSON.parse` rather
than replacing it with a custom delimiter/escaping codec. JSON encoding
guarantees that `LevelPath.serialize` never contains raw control characters—an
invariant `RowId` relies on for its `\u001f` divider and `identity.fc.test.ts`
fuzzes with hostile characters and lone surrogates. Do not swap the codec unless
a benchmark profile identifies `LevelPath` parsing as a real hotspot.
