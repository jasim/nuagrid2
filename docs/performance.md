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
whose rows come as a new list, nor long lists, which are kept as pages. Today
`removeRows` of many rows still saves them one after another; sending them as
one commit waits for paste.

The other pass allowed over a level's rows is the one that finds which of them
no collapsed row hides (`withoutNodesUnderCollapsed`). It runs when a row is
collapsed or expanded, and when rows come, go or change depth, since any of
those can hide or list any number of rows. It may not run when only values
change, nor while every row of the level is set expanded: at a million rows it
takes tens of milliseconds, and saving a cell takes well under one. Collapsing a
row goes through no open level. The levels under the hidden rows stay as they
are, and are looked at when those rows are listed again.

Keep rendering work proportional to _what is mounted and changed_. Separate
structural changes from value changes via granular, non-nesting topics (e.g.,
row sequence vs. row vs. cell) indexed by prefix so invalidation walks are
bounded by mounted viewport subscribers rather than total row count, and compare
cached snapshots field by field before waking listeners so unchanged views do
zero render work.

A column's width never depends on the text in its cells, because each row
carries its own copy of the level's column widths: a cell that changes lays out
its own row alone, and the rows still line up. Never give a column a width such
as `max-content`: it would also change with the rows that happen to be mounted.
Do not share the widths through `subgrid` either: with thousands of rows
mounted, one changed cell makes the browser lay out all of them again. With a
few dozen mounted the difference is negligible.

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
