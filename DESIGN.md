# The design of Nuagrid2

This document is for someone who is about to change the grid's code. It has
three parts: what the grid is made of, with one user action followed through all
of it; the laws that hold in the code today, each with the check that holds it;
and which guide in `docs/` to read next. It describes the code as it stands.

Paths are under `packages/core` unless they begin with `docs/`, `scripts/` or
`ledgers/`. A name such as `core/requests` is a module under `src`.

## The design on one page

The grid is one immutable value, `GridState`, and one pure function that makes
the next one:

```ts
function transition(state: GridState, input: GridInput): GridTransition;

type GridTransition = {
  readonly state: GridState;
  readonly invalidation: Invalidation; // the topics whose views may have changed
  readonly notices: readonly GridNotice[]; // what to tell the host and the renderer
  readonly reply: GridReply; // accepted, or refused and why
};
```

A `GridInput` is either a command, from the host or the renderer, or the result
of an effect, such as the rows that a fetch brought. `transition` does no I/O,
so any rule of the core can be tested with a state and an input. The shell holds
the current state and does everything that touches the outside.

### The state and who owns each part

Most of `GridState` belongs to four state modules, which never import each
other. When one needs a fact that another owns, `transition` passes it as an
argument. So each can be read and tested alone, and a fact is changed in one
place.

| Fields of `GridState`                            | Owner                                                                                                                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openLevels`                                     | `OpenLevels`: which levels are open, the query, page and mounted rows of each, and the schema as the core reads it (`GridStructure`)                                                 |
| `rowsByLevel`                                    | `ListedRows`, one value for each open level: the rows that the data source gave, which of them are listed, and the unsaved writes laid over them                                     |
| `sync`                                           | `DataSync`: every unsaved write, new rows and removes among them, the fetch that is out for each level, and which levels are stale                                                   |
| `cursor`                                         | `Cursor`: where the cursor is, the open edit, the cell where a range began, and a `focusRow` that waits for rows                                                                     |
| `detailsExpansion`, `rowExpansion`               | `Expansion`, a type in `core/shared`: which rows show their detail levels, and which show the rows under them in their own level                                                     |
| `selectedRows`                                   | `SelectedRows`, a type in `core/shared`: the selected rows, by level                                                                                                                 |
| `effects`                                        | `core/effects`: the outside work that the state asks for. It is derived from `life`, `openLevels` and `sync`, and is stored because deriving it anew goes through every open level   |
| `nextPromiseId`, `nextEditId`, `nextDraftNumber` | `core/transition`: counters, so that ids come from the state. The remaining fields, such as `life` and `writableLevelNames`, are also its own, or were set when the grid was created |

A level is named by its `LevelPath` and a row by its `RowId`, which contains the
path of its level. The modules, the data source and the host all use these
names.

### The steps of `transition`

1. `parseEdit` (`core/requests`) decides what the input does to an open edit:
   keep it, cancel it or commit it. It also finds results that come too late.
2. `parseInput` (`core/requests`) checks the input against the state in which
   the edit has ended. It gives `CheckedInput` steps, or a `GridRefusal`.
3. `perform` carries out the steps on a `GridDraft`. The draft calls the state
   modules and keeps the rules that concern two or more of them. For example, it
   moves the cursor before it stores rows that no longer have the cursor's row.
4. `finalize` reads the `GridChange` list that the draft recorded, and derives
   the effects (`recomputeEffectsOfChangedLevels`), the invalidation
   (`invalidatedBy`) and the notices (`noticesOf`).

`core/movement` says where a step of the cursor leads, and `core/cell-range`
which cells are in the range. Both read the state and own none of it. When you
add a rule about two modules, put it in `src/core/transition/grid-draft.ts`,
because every path that changes those modules goes through it.

### Effects

An effect is a value that describes work outside the core. There are three
kinds: `outsideChanges`, which listens for rows that changed elsewhere, `fetch`
and `commit`. Each has a `Ticket`, such as `fetch:17`. The shell compares
`state.effects` with what is running, and cancels and starts effects until the
two agree. So the core never sends an order to cancel: work ends when the state
no longer lists it, and a new fetch replaces an old one because its ticket is
another.

### Topics, views and notices

A component watches a `Topic`: the grid, a level, a row, a cell and a few more,
named by `topics`. `select` makes the view of a topic from the state.
`invalidation` names the topics that may have another view, and the shell's
`SnapshotStore` selects only those that someone watches, and wakes a listener
only if a field of its view changed. Subscriptions do not nest: a change of a
cell does not wake those who watch its level.

A notice is told once and has no result: an event for the host, the end of a
promise, the action of a cell, or a `dom` request for focus or scrolling.

### The shell, the renderer and the data source

- **The shell** (`src/shell`) is `createRuntimeShell`, with the functions that
  call the data source (`createDataSourceEffectRunners`). `createGridRuntime`
  puts them together with `transition`. After each input the shell reconciles
  the effects, gives `transition` what they emitted, and repeats this until
  nothing is left. Then it delivers: topics first, notices after them. So a
  listener always sees a finished state.
- **The React renderer** (`src/react`) draws views. `useTopic` reads one topic,
  `NuagridRoot` listens to the pointer and the keyboard on its outermost box and
  turns them into commands, and `DomRequests` carries out the `dom` notices
  after React has committed. Heights, pixels and DOM focus are facts of the
  renderer and never enter `GridState`. `src/column-preset` has the ready-made
  columns, cells and editors.
- **The data source** is the host's. `DataSource` has `fetch`, and may have
  `commit`, `subscribeRowsChanged` and `levelAbilities`. It may answer at once
  or later. The package's own `createInMemoryDataSource` has the same contract
  and no private way in.

### One action, from key press to saved row

A user changes the quantity on a line of an order from 2 to 3 and presses Enter.
No other save is out.

1. While the user types, the editor calls `reportEditValue`. `Cursor` keeps the
   value. No topic is invalidated, because only the editor shows it.
2. Enter makes the editor call `commitEdit` with the value 3 and the direction
   `"down"`. The shell gives `transition` the command.
3. `parseEdit` says that the edit ends with a commit. `GridDraft.endEdit` has
   `DataSync` store the write, which is marked as sent at once because no other
   commit is out. The same step lays the write over the row, so the cell shows 3
   while the row that the data source gave still has 2.
4. `parseInput` gives the step that moves the cursor down. `perform` asks
   `core/movement` which cell is below, and moves the cursor there.
5. `finalize` lists a `commit` effect. It invalidates the topics of the written
   row, of its cells, of the cursor and of the two cells that the cursor left
   and reached, among others. The notices are `cursorChanged` and `dom`
   requests.
6. The shell starts the effect, which calls the data source's `commit`. It then
   wakes the listeners whose views changed, tells the host where the cursor is,
   and the renderer moves focus.
7. The answer comes back as a result with the ticket of the commit. `DataSync`
   drops the write, and `ListedRows.putSaved` puts the saved value into the row.
   The host gets `writeSaved`. Nothing is fetched.
8. If the save also changed the order's total and the answer did not say so, the
   data source reports it through `subscribeRowsChanged`. That is a result of
   the `outsideChanges` effect. It marks the list of orders as stale, which is
   then fetched.

If the data source refuses the write in step 7, the write stays over the cell,
marked, and the user retries it, cancels it or types again.

## The laws that hold

A law here is a sentence that must be true after every input. Most are checked
by code that is used by many tests:

- **`brokenLaws`** (`testing/laws.ts`) judges one transition, and
  **`brokenRules`** (`testing/valid.ts`) judges one state. Each gives a sentence
  for what is broken. Most sentences of `brokenLaws` begin with the name of a
  law, such as "Law 5" or "Edit", and the names below are the same. Two differ:
  one that begins "A command refused as" is Parse, and one that begins "Writes"
  is Commits, or the answered writes of Events.
- **The session suite** (`testing/laws.fc.test.ts`) calls both after every step
  of generated sessions. Its **shell suite** drives the real shell with the same
  kind of steps.
- Most example test files in `src/core/transition` call `brokenLaws` after each
  input as well. They run with `pnpm test`, and the `*.fc.test.ts` suites only
  with `pnpm test:fc`. `AGENTS.md` says when to run which.

"Check 2" and the like are the numbered checks of `scripts/checks.mjs`, which
`pnpm checks` runs.

### The state and `transition`

- **Law 1, one writer.** Only `createGridState` and `transition` make a
  `GridState`, and nobody writes to one. Everyone may therefore keep a state and
  compare parts of it by identity. _Session suite, over frozen states; check 15
  for who may replace the rows and the expansion._
- **Law 2, results come later.** The result of an effect is a later input, also
  when the data source answers inside the call. No transition runs inside
  another. _Shell suite; `src/shell/runtime-shell.test.ts`._
- **Law 3, total.** `transition` returns for every state and input. If it throws
  all the same, that is a bug: the shell stops the grid, shows its `life` as
  `"faulted"` and tells the `fault` listeners. _Session suite;
  `src/shell/runtime-shell.test.ts` for the fault._
- **Law 4, values only.** The same state and input give an equal transition.
  `transition` reads no clock and no random source. _Session suite, with both
  replaced by functions that throw._
- **Law 5, late results do nothing.** A result whose ticket is not in
  `state.effects` returns the same state, with no notices. So nobody has to
  check whether an answer is still wanted. _`brokenLaws`._
- **Parse.** An input is checked before it is carried out, and a refused command
  returns the very state it was given, with an open edit still open.
  _`brokenLaws`._
- **Law 7, valid.** Every state keeps the rules in `brokenRules`. Among them:
  each open level has rows and a load, a level is under a row that can have
  details, a mounted level that is stale has a fetch out, and `effects` is what
  `allEffects` derives from the rest. _`brokenRules`._
- **Law 10, work follows the change.** The work of one change does not grow with
  the open levels or the rows of a level. `docs/performance.md` names the passes
  that are allowed. _`src/core/transition/work-follows-change.test.ts` for what
  a cell write replaces; "law 10" in the session suite's file for counts of work
  and of rows read. Neither sees every pass that only reads, which `pnpm bench`
  measures._
- **Law 11, a module's type is its own.** Code outside a module reads and
  changes its type only through its functions, and imports follow one matrix.
  _`src/package-boundaries.test.ts` for the imports; check 2 for the fields, in
  `src/core`, `src/selectors` and `src/shell`._
- **Changes.** A new kind of `GridChange` does not compile until `invalidatedBy`
  and `noticesOf` say what it does. The compiler does not ask whether the new
  kind starts or ends an effect: `recomputeEffectsOfChangedLevels` reads only
  the kinds it names, and law 7 finds an effect that it missed.
  _`pnpm typecheck`; check 9, which allows no `default` in a switch over a
  union._

### Saving and fetching

`docs/data-sources.md` explains most of these and why they are so.

- **Commits.** At most one commit is out in the whole grid. It has the oldest
  waiting write and all others of its kind in its level. Once sent, it stays in
  `state.effects` until it is answered or the grid is disposed, also when its
  level closes. _`src/core/data-sync/data-sync.fc.test.ts`; `brokenLaws`
  ("Writes")._
- **Saved values do not go back.** An answer to a fetch that was sent before a
  save cannot bring the old value back, because the save is put into that answer
  (`userEditsSavedDuringFetch`). _"The user's writes, against the table of the
  data source" in `testing/laws.fc.test.ts`._
- **After a save.** A confirmed save sends no fetch and marks nothing stale. An
  unclear one marks its level and the open levels above it stale at once, and
  the grid never decides whether it was saved.
  _`src/core/data-sync/data-sync.test.ts`._
- **Law 13, a failed write stays.** A write that was refused or is unclear
  leaves the failed ones only when the user or the host sends it again or
  cancels it, writes its cell again, removes its row, or disposes the grid. No
  answer to a fetch removes it. A new row that failed stays failed when its
  cells are written, and only a retry or a submit sends it again, with the new
  values. _`brokenLaws`; `src/core/transition/new-rows.test.ts` for the new
  row._
- **Level end.** When a level closes, its rows and its fetch go and its writes
  stay. A new row in which something was written is sent, and one in which
  nothing was is dropped. _`brokenLaws`._
- **No refusal below.** A new query, a page turn or a remove is never refused
  because of a write or an open edit in a level below. Someone who sorts the
  orders need not find the line that failed first.
  _`src/core/transition/query-and-pages.test.ts`, `new-rows.test.ts` and
  `edits.test.ts` beside it._
- **Query.** `setQuery` or `setPage` with what the level has already returns the
  same state and replies `settled: "unchanged"`. _`brokenLaws`._

### Rows, the cursor and edits

- **Rows.** A row allows at most what `capabilitiesFor` gives for its kind:
  whether the cursor can be on it, and whether the user can select or edit it.
  _`brokenRules` for the cursor; "a level with a row of every kind" in
  `src/core/transition/cell-ranges.test.ts`._
- **Cell editability.** `openEdit` is refused for a cell whose view does not say
  `isEditable`. In a grid of `interactionMode: "cell"`, one whose view does say
  it is refused only when the row or its level is hidden, or when the open
  editor holds text that cannot be parsed. In a grid of whole rows `openEdit` is
  always refused. _`brokenCellEditability` in the session suite;
  `src/core/transition/selected-rows.test.ts` for whole rows._
- **Outline.** A level lists exactly the rows that no collapsed row hides, in
  the order of the data source. _`brokenRules`;
  `src/core/transition/trees.fc.test.ts`._
- **Expansion.** Whether a row is expanded is kept while the row is not loaded,
  so it comes back as it was. A command that sets all rows at once also counts
  for rows that are not loaded. An answer expands a row in three cases: when a
  search returned it only for a match under it, when it would hide the row that
  the cursor is on, and when a `focusRow` waits for a row under it.
  _`src/core/shared/expansion.fc.test.ts`; `src/core/transition/trees.test.ts`
  and `focus-row.test.ts` beside it._
- **New rows.** In a level that takes new rows, on the last page or in a list
  without pages, the unsaved new rows and then the blank row (the entry row)
  stand below the level's own rows and above the summary and static rows that
  end it. Other pages list none, except while the cursor keeps them there after
  a save filled the page. _`brokenRules`;
  `src/core/transition/query-and-pages.test.ts`._
- **Keys.** The grid never gives two new rows the same key, in any levels and
  also after a level closed. _`src/core/transition/new-rows.test.ts`._
- **Row ids.** No two rows of a level have the same id. A new row gets another
  id when it is saved. The cursor and the selection follow it, and if the level
  does not have the saved row, the cursor goes to a row beside it.
  _`brokenRules`; `brokenLaws`; `src/core/transition/cross-slice-rules.test.ts`,
  and `selected-rows.test.ts` beside it for the selection._
- **Cursor.** The cursor is nowhere, or on a listed row of a shown level. An
  answer does not take it off a row that the level still has, unless the row is
  now of a kind that cannot hold it. A refetch that leaves out a row that the
  user can edit keeps the row listed until the cursor leaves it, because the
  next key would otherwise change another row. _`brokenRules`; `brokenLaws`._
- **Edit.** An open edit ends by what the user or the host does, or when its
  cell can no longer be edited. What was typed is then written, unless the edit
  was cancelled. Text that the column cannot parse refuses a command that would
  save it (`editUnparsed`). It is lost only when the edit is cancelled or its
  cell is taken away. _`brokenLaws`; `src/core/transition/edits.test.ts`._

### What the outside is told

- **Law 6, topics are complete.** If the view of a topic differs after a
  transition, the invalidation covers that topic. Otherwise a component would
  show an old value. After a dispose only the `grid` topic is covered, because
  every listener is then let go. _`brokenLaws`, which selects every topic._
- **Law 8, the shell runs what the state lists.** After every input the running
  effects are those of `state.effects`, and after a dispose none is running. The
  shell has no rule about rows, cells or writes. _Shell suite for the effects;
  `src/package-boundaries.test.ts` for what the shell may import._
- **Law 9, one command.** A public method that changes the state gives
  `transition` exactly one `GridCommand`, and the renderer has no other way. So
  whatever the renderer does to the state, a host can do too. _Shell suite;
  `testing/recorded-shell.test.ts`._
- **Promises.** Each promise that a command starts waits for one thing, a fetch,
  a write or a `focusRow`, and ends once. It ends after the listeners were told
  of the state it waited for. _`brokenLaws`; the shell suite; check 18 for the
  one place that ends a promise._
- **Events.** `cursorChanged` is told once for an input after which the cursor
  is somewhere else, and not otherwise. A dispose, which also takes the cursor
  away, tells none. Each answered write is told once, as `writeSaved` or
  `writeFailed`, but for a failed one that a newer write or a remove had
  replaced. _`brokenLaws`._
- **Focus.** Only a command asks to move keyboard focus to the cursor, an editor
  or the pager, so a late answer cannot take it from another part of the page.
  The one exception is the row that a `focusRow` waited for. _`brokenLaws`._

### Not built, or not held

- Long lists that load in parts as the user scrolls are not built: a level is
  fetched whole or one page at a time. Laws 12 and 14 are about such lists, so
  they are not built either.
- It is no law that only `finalize` reads the `GridChange` list.
  `deselectUnlistedRows` in `src/core/transition/grid-draft.ts` reads it too, to
  find the levels whose rows were listed anew.
- When the save of a new row is unclear, nothing warns the user that a retry may
  add the row twice.

## Where each guide takes over

`README.md` has the picture of the data flow and the layout of the workspace,
and `AGENTS.md` the principles behind the design. Read the guide of an area in
full before changing it:

| Guide                             | Read it for                                                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `docs/boundaries-and-layering.md` | Adding or reshaping a module or a public type: how a module file is laid out, what goes in which layer, and settled rulings |
| `docs/data-sources.md`            | Fetches, commits, failed writes, queries and pages: what the grid does by itself, and what the data source must say         |
| `docs/row-ontology.md`            | The six kinds of row and what each allows, ids and keys, trees, groups and new rows                                         |
| `docs/performance.md`             | What a transition, a render and a step of a scroll may cost, and why rows, widths and heights are stored as they are        |
| `docs/naming.md`                  | The naming rules, and the words that mean different things in different places                                              |
| `docs/measuring.md`               | The pages and benchmarks that show speed and memory, and how to read them                                                   |
| `CONTRIBUTING.md`                 | Setup, commands and test lanes                                                                                              |

The header comment of each module file says what the module owns and what it
does not know. When this document and the code differ, the code is right:
correct the document in the same change.
