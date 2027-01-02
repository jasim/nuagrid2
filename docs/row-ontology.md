# Row Ontology & Capabilities

A structured data grid rarely displays only uniform rows of records. Real-world
views of flat, grouped, and nested data combine persisted records, unsaved
drafts, read-only parent rollups, collapsible group headers, standalone summary
lines, and rows that are only there to be looked at.

Without a clear model, two problems appear quickly:

1. **Domain leakage** — business terms (such as _opening balance_, _closing
   balance_, _subtotal_, _budget baseline_, or _variance_) become core row
   types, forcing the grid to grow a new branch for every new domain.
2. **Scattered conditionals** — keyboard navigation, selection, range sums,
   editing, expansion, and row actions branch on row types directly,
   accumulating redundant or contradictory flags.

This specification separates the problem into three layers:

- **Row Kind** — what the row _is_ structurally to the grid (a small, closed,
  domain-agnostic ontology).
- **Row Capabilities** — what the interaction layer _may do_ with the row (six
  direct behavioral axes, mapped totally from row kind).
- **Variant** — what the row _means_ to the consuming application (an open,
  opaque tag for visual styling and domain semantics).

---

## 1. Row Kinds (The Structural Ontology)

Every row displayed in a grid belongs to one of **six** kinds, organized into
three tiers. Each domain entity maps to **at most one row** in a level (either
`record` or `computed-record`, never both).

### Tier 1 — Entities

Rows that represent a real item in the dataset. They can be selected, targeted
by row-level operations, and navigated with both the cell cursor and row cursor.

| Kind                  | Meaning                                                                                                                                                                               | Examples                                                                                                                |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------- |
| **`record`**          | A persisted, editable item with its own values (which may include row-local formula or derived columns). Can expand into child rows or nested levels when it has children.            | A transaction, an invoice, a line item, a task, a customer.                                                             |
| **`draft`**           | An unsaved, provisional item being entered or edited before persistence. Can sit as a child inside a tree or group, but cannot itself be a parent.                                    | A blank new-entry row, an inline "add child" row, a queued unsaved item.                                                |
| **`computed-record`** | A persisted aggregate/rollup entity whose values summarize other rows (typically its descendants) rather than being directly editable. Still selectable, activatable, and expandable. | A parent account in a Chart of Accounts, a summary task in a WBS, a project or department row showing rolled-up totals. |

### Tier 2 — Structure & Summaries

Rows that organize or summarize entities. Users can navigate to them in
cell-grid mode and copy their values (with `group-header` rows also reachable
via the row cursor), but they are not entities and cannot be selected for row
operations.

| Kind               | Meaning                                                                                                                                                                                                                               | Examples                                                                                                             |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------- |
| **`group-header`** | A collapsible header bar representing a group of rows, carrying aggregate values for its members. Pressing Enter or Space anywhere on the row (in cell-grid or row-list mode), or clicking its disclosure control, toggles expansion. | A `"Status: Open"` group header, a `"Q1 2026"` grouped section.                                                      |
| **`summary`**      | A standalone, read-only line of values summarizing or framing the table or a group. Copyable via cell cursor, but not selectable, expandable, or summable.                                                                            | A group subtotal, a grand total, an opening or closing balance, a carried-forward line, a budget baseline or target. |

### Tier 3 — Static

Space or text that the user only looks at. It does not participate in keyboard
navigation, selection, or data math. The data source may still change it.

| Kind         | Meaning                                                                                                              | Examples                                                              |
| :----------- | :------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------- |
| **`static`** | A non-interactive row, which no cursor can be on. A figure such as a total is a `summary`, so that it can be copied. | A blank line that keeps two lists level, a divider, a section banner. |

---

## 2. Row Capabilities (The Behavioral Contract)

The interaction layer (keyboard navigation, cursor movement, row selection,
editing, expansion, cell activation, range math) never branches on `RowKind`
directly. It reads a `RowCapabilities` record derived from the kind, where every
field directly answers one concrete behavioral question.

```ts
export const ROW_KINDS = [
  "record",
  "draft",
  "computed-record",
  "group-header",
  "summary",
  "static",
] as const;

export type RowKind = (typeof ROW_KINDS)[number];

export type RowCapabilities = {
  /**
   * Which cursors may land on the row.
   * - "cellAndRow": accepts both the cell cursor and the row cursor.
   * - "cell": accepts the cell cursor (for inspection & copy), skipped by the row cursor.
   * - "none": skipped by all cursor navigation.
   */
  readonly cursor: "none" | "cell" | "cellAndRow";

  /**
   * Whether the row can join row selection and be targeted by row-level operations.
   */
  readonly isSelectable: boolean;

  /**
   * Whether cells on this row can be edited, and where edits write.
   * - "source": writes to the persisted data source.
   * - "draft": writes to the local unsaved draft.
   * - "none": read-only.
   */
  readonly editing: "none" | "source" | "draft";

  /**
   * How the row can be expanded or collapsed.
   * Grid-owned disclosure controls are governed exclusively by this axis, never by `canActivateCells`.
   * - "toggle": expands/collapses, when it has children, via its disclosure control, by Space with the cursor on the cell that draws the control, by Enter there when Enter does not edit the cell and the cell has no action, or by ArrowRight/ArrowLeft in row-list mode.
   * - "row": pressing Enter or Space anywhere on the row (in cell-grid or row-list mode), or clicking its disclosure control, toggles expansion.
   * - "none": cannot expand.
   */
  readonly expansion: "none" | "toggle" | "row";

  /**
   * Whether numeric cells on this row participate in range sums.
   * False for aggregate/rollup, summary, and static rows to prevent double-counting.
   */
  readonly isSummable: boolean;

  /**
   * Whether Enter and Space can run a column's `activation` on this row's cells.
   * Does NOT gate a press on a link that the host draws, which is the browser's, or grid-owned disclosure controls (which follow `expansion`).
   * False on computed-record rows, so Enter goes on to expansion and row activation, and false on group-header, summary, and static rows.
   * A summary row usually names nothing to open, and a column's action is written for records: that of an "Open" column must not run on the total.
   */
  readonly canActivateCells: boolean;
};
```

### Capability Matrix

`capabilitiesFor` is a total map (`Record<RowKind, RowCapabilities>`),
guaranteeing compile-time exhaustiveness whenever a kind is added or changed.

| Kind                  | `cursor`       | `isSelectable` | `editing`  | `expansion` | `isSummable` | `canActivateCells` |
| :-------------------- | :------------- | :------------- | :--------- | :---------- | :----------- | :----------------- |
| **`record`**          | `"cellAndRow"` | `true`         | `"source"` | `"toggle"`  | `true`       | `true`             |
| **`draft`**           | `"cellAndRow"` | `true`         | `"draft"`  | `"none"`    | `true`       | `true`             |
| **`computed-record`** | `"cellAndRow"` | `true`         | `"none"`   | `"toggle"`  | `false`      | `false`            |
| **`group-header`**    | `"cellAndRow"` | `false`        | `"none"`   | `"row"`     | `false`      | `false`            |
| **`summary`**         | `"cell"`       | `false`        | `"none"`   | `"none"`    | `false`      | `false`            |
| **`static`**          | `"none"`       | `false`        | `"none"`   | `"none"`    | `false`      | `false`            |

> **Note on `isSummable` and `canActivateCells`:** These two axes happen to take
> the same values across all six structural kinds, but are intentionally kept
> distinct because they govern unrelated behaviors (range math vs. cell
> activation) and can be narrowed independently at the column or cell level.

### Structural Ceiling vs. Instance-Level State

`RowCapabilities` defines the **structural ceiling** for a row kind — the
maximum that kind is allowed to do. Instance-level state, level configuration,
and column metadata can **narrow** capabilities for a specific row or cell, but
can **never widen** them:

- A read-only level, a column without `edit`, or a column whose `edit.canEdit`
  says no for the row narrows `editing` to `"none"` for that cell, while the row
  remains `isSelectable: true` and `isSummable: true`.
- A **hybrid parent `record`** (an entity with directly editable fields such as
  `name` or `owner`, alongside rolled-up columns such as `totalCost`) stays a
  `record` and narrows its rolled-up cells to `editing: "none"`,
  `isSummable: false`, and `canActivateCells: false` — avoiding double-counting
  without losing inline editing on its own fields. The column says the first of
  these with `edit.canEdit`, as in `canEdit: (row) => !row.values.isParent`.
- A leaf `record` or `computed-record` with no children has
  `expansion: "toggle"` structurally, but renders no disclosure control at
  runtime. The grid sees by the `depth` of the rows that none is under it, and
  only the data source can say that it has no rows in its detail levels
  (`RowNode.canExpandDetails: false`).
- A row that a search returned only for the matches under it
  (`RowNode.isListedOnlyForSearchResultDescendant`) keeps its kind and every
  capability. It is muted and was expanded for its matches, and the user can
  edit and collapse it as any other.
- Conversely, an instance flag can never make a `summary` or `computed-record`
  editable, and neither can a column's `canEdit`.

`isCellEditable` in `core/shared/capabilities.ts` is the one rule for whether
the user can edit a cell. It asks the level, the column, the row's kind, whether
the row is being saved, and last the column's `canEdit`, and each of them can
only take away. The condition is in the column's schema because a data source
does not decide what a user may type over. It may read the row and nothing else:
the grid asks again only when the row changes, so a condition that read who is
signed in could leave a cell shown as editable when it is not. The rule is for
the user's own edits. A host's `writeCells` may write what the user may not, so
it does not ask `canEdit`.

---

## 3. Variant (Domain Flavor)

Domain-specific labels do not belong in `RowKind`. A data source may attach an
optional, opaque variant tag (`variant?: string`) to any row. The grid does not
interpret this string; it passes it through to renderers and reflects it in the
DOM alongside the structural kind:

```html
<!-- Financial ledger -->
<tr data-row-kind="summary" data-row-variant="opening">
  ...
</tr>
<tr data-row-kind="record">
  ...
</tr>
<tr data-row-kind="summary" data-row-variant="subtotal">
  ...
</tr>
<tr data-row-kind="summary" data-row-variant="closing">
  ...
</tr>

<!-- Project budget -->
<tr data-row-kind="computed-record">
  ...
</tr>
<tr data-row-kind="summary" data-row-variant="baseline">
  ...
</tr>
<tr data-row-kind="summary" data-row-variant="variance">
  ...
</tr>
```

Opening balances, closing balances, subtotals, and budget baselines can each
have distinct styling without adding domain concepts to the grid core (and
without colliding with grid-level `presentation` modes such as tabular vs.
cards).

---

## 4. Identity, Interaction, Range, and Pipeline Semantics

### Names of Levels and Rows

A level is named two ways and a row two. Each name says something different and
is stable for a different span:

| Name        | What it names                                                        | The same for as long as        | Owned by                                         |
| :---------- | :------------------------------------------------------------------- | :----------------------------- | :----------------------------------------------- |
| `levelName` | A level as the schema declares it: `orders`                          | the schema                     | the host's schema                                |
| `LevelPath` | A level in the data: the orders under customer Acme                  | the data has the rows above it | the grid, from the schema and the row keys above |
| `rowKey`    | A row within its level, whatever its kind                            | the data has the row           | the data source; for an unsaved row, the grid    |
| `RowId`     | A row anywhere in the grid: its `LevelPath`, namespace, and `rowKey` | the data has the row           | the grid                                         |

At most one level is open at a path, so the path names it. A level that closes
and opens again is the same level, starting afresh: what it had fetched went
when it closed. A level has one list of rows, loaded as one or a page at a time.
Whether a row has changed is never answered by an id: it is answered by its
node, which the data source keeps as the same object while the row is unchanged.

### Row Identity & Key Uniqueness

- Every row in a level is uniquely identified by `(path, namespace, rowKey)`,
  where `namespace` is `"entity" | "group" | "summary" | "static"`. `kind` is a
  mutable property of the row, not part of its identity.
- All Tier 1 kinds (`record`, `computed-record`, and `draft`) share the
  `"entity"` namespace. As a result, an entity can transition
  `record ↔ computed-record` (e.g. when a leaf task gains or loses children)
  without changing its `RowId`.
- A `draft` row's key is made by the grid, from a counter that starts again with
  each grid, so it cannot name a stored row and is not sent to the data source.
  The data source gives the saved row its key, so a new row's `RowId` always
  changes when it is saved, by one path: Data sync says which `RowId` became
  which, and a cursor on the new row follows once the level lists the saved one.
- Separating `"entity"`, `"group"`, `"summary"`, and `"static"` namespaces
  prevents `RowId` collisions between domain records and structural rows. Host
  keys are unique in a level already (below); the namespace matters for keys the
  grid takes from elsewhere, such as a group header's key, which is made from
  the values of its group and of those around it (`layOutByGroups`).
- Within the rows a host supplies for one level, every `rowKey` must be unique
  whatever the row's kind: a `summary` row may not reuse a record's `rowKey`,
  even though their `RowId`s would differ. A fetch that brings rows that break
  this has failed: the level shows the error and keeps the rows it had. So has
  one that brings a `rowKey` of the form the grid keeps for new rows
  (`createDraftKey`), since a command names a row by its key alone. Each level
  is fetched when it opens, so the rows under a collapsed row are not checked
  until it is expanded. A level may contain multiple `summary` rows (for
  example, an opening balance, a group subtotal, and a closing balance), so give
  each its own `rowKey` (e.g. `"opening"`, `"subtotal-q1"`, `"closing"`).
- Because each entity maps to a single row (`record` or `computed-record`), an
  entity never appears twice in the same level and never requires deduplication
  during selection or bulk operations.

### Cell Ranges: Copy, Sum, Paste, and Fill

- **Copy**: A rectangular cell range spans all rows between its endpoints
  regardless of kind. The end of a range that is moved by key passes over a
  `static` row, because the cursor is on that end. Each value is copied as plain
  text that pastes back, not as the cell formats it, unless the column's `copy`
  gives something else.
- **Range sums**: The sum under the highlighted cells includes only cells whose
  effective `isSummable` is `true` (`record` and `draft` rows, excluding any
  cell narrowed to `isSummable: false`). `computed-record`, `group-header`,
  `summary`, and `static` rows are excluded so subtotals, opening/closing
  balances, and rollups are never double-counted.
- **Paste & drag-fill**: Write-side range operations target only cells that are
  effectively editable, as `isCellEditable` says. Non-editable rows within a
  mixed-kind range are skipped cleanly so pasting across a grouped or subtotaled
  view preserves alignment without failing.

### Navigation Modes, Selection, Activation, and Lifecycle

- **Cell-grid vs. row-list cursor**: Rows with `cursor: "cellAndRow"` (`record`,
  `draft`, `computed-record`, `group-header`) are reachable in both navigation
  modes. Rows with `cursor: "cell"` (`summary`) are reachable for keyboard
  inspection and copy in cell-grid mode, and skipped by the row cursor in
  row-list mode (while remaining present in the table DOM for visual scanning
  and assistive technology). A host asks for row-list mode with the runtime
  option `interactionMode: "row"`, for the whole grid. It is not in the schema,
  because the same levels can be edited on one screen and picked from on
  another. The cursor is then never on a cell: `cursorDestinationOf` and
  `cursorLocationOnRow` give the row for any cell. So nothing that needs a cell,
  such as an editor or a range, needs a rule of its own for that mode.
- **Who selects in row-list mode**: The user's presses and keys move the cursor
  and select in the same transition. The two stay separate facts, so a host's
  `moveCursor`, and a cursor whose row left the list, select nothing.
- **Persisted records vs. drafts**: Only rows with `isSelectable: true` join row
  selection. Row activation (opening a persisted detail view) is derived from
  capabilities as `isSelectable && editing !== "draft"`, so persisted entities
  (`record` and `computed-record`) activate while unpersisted drafts do not.
- **Draft lifecycle on delete**: `editing === "draft"` routes row removal
  through the draft lifecycle controller rather than persisted-record deletes. A
  draft that is being saved is read-only until its answer, so it cannot be
  edited or removed then. Any other draft is dropped at once, with nothing sent.
  That follows from the draft's save state, not from `editing === "draft"`
  alone.
- **Cell activation vs. row activation**: Cell activation runs the column's
  `activation`, such as opening the customer that a cell names. Row activation
  tells the host's `rowActivated` listeners that the user opened the row. Enter
  does the first of these that applies: it opens the editor, runs the cell's
  action, expands or collapses the row, or opens the row. When none applies, the
  key is left to the page. The action comes before expansion because Space
  expands the row in the same cell, so both have a key. Space runs the action in
  every column but the one with the expansion control.
- **Which rows and levels activate**: A cell has an action when its row has
  `canActivateCells: true` and the column's `canActivate` does not say no.
  Otherwise Enter goes on to the next meaning. So on a `computed-record`, which
  has `canActivateCells: false`, Enter expands or opens the row. Enter opens
  rows only in a level whose `options.activatesRowsOn` includes `"enter"`, and a
  press only where it includes `"press"`. A press never runs a cell's action: a
  link in the cell is drawn by the host, and the browser follows it. Grid-owned
  disclosure controls are governed by `expansion` and are never suppressed by
  `canActivateCells: false`.
- **Group selection**: A `group-header` is not itself a selectable entity
  (`isSelectable: false`). If a grid offers "select all rows in this group", it
  should be an explicit group-selection affordance (such as a group checkbox or
  dedicated shortcut), keeping Enter and Space unambiguous for
  `expansion: "row"`.

### Nested Levels & Trees

- Both `record` and `computed-record` have `expansion: "toggle"`, allowing flat
  parent-child hierarchies, multi-level nested tables, and rolled-up parent
  trees (such as a Chart of Accounts or WBS) to expand uniformly without
  branching on `row.kind`. In cell-grid mode, users toggle by clicking the
  disclosure control, or with Space while the cursor is on the cell that draws
  it (the column with `hasExpansionControl`). Enter toggles there too, unless it
  edits the cell or runs the cell's action. On a row's other cells those keys do
  not toggle. In row-list mode, ArrowRight/ArrowLeft expand and collapse the
  focused row while Enter activates and Shift+Space selects.
- Rows of one level stand under one another by their `depth`, which the data
  source gives with each row: the deeper rows that follow a row are under it,
  and a collapsed row hides them. The core knows nothing else of a tree. Which
  row is whose parent, and so the order and the depths, is for the data source
  to say. A row that has rows under it expands and collapses those with the
  expansion control and its keys (`setRowExpanded`); one that has none, its
  detail levels (`setDetailsExpanded`). Both states are kept apart, so that
  expanding every row of a tree opens no detail level.
- The column that draws the expansion control is also the one whose content
  stands further in with the row's `depth`. A row with nothing to expand keeps
  the control's space, so that rows at one depth line up. A level with such a
  column is a `treegrid`. Its rows say their depth from 1 as `aria-level`, where
  they stand among the rows beside them as `aria-posinset` and `aria-setsize`,
  and as `aria-expanded` what the control would close. Any other level is a
  `grid`, where ARIA has no levels of rows.
- A hidden row is still loaded. A command that names it by id or key works, and
  only the cursor cannot be on it. A `summary` never hides rows, though deeper
  ones may follow it.
- A new row is under none until an answer places it: it stands below the level's
  own rows and above the summaries that end the level, at depth 0. No collapsed
  row hides it.
- `draft` rows may stand in a level with a tree or groups, but have
  `expansion: "none"` and cannot own child levels.
- `group-header` has `expansion: "row"` and `cursor: "cellAndRow"`, allowing
  keyboard users in both cell-grid and row-list modes to step through groups and
  expand or collapse them with Enter or Space (and pointer users to click the
  disclosure control). It is a node of the data source like any other, with the
  rows of its group after it, one deeper. Its label and count are in
  `RowNode.group` and its totals in `values`; the grid works out none of them.
  In the column with the expansion control it shows the label and count, and in
  any other column its total, or nothing where it has none. It has no detail
  levels. A `summary` too shows nothing in a column where it has no value.

### Data Pipeline (Sorting, Filtering, Positioning)

Sorting, filtering, and structural placement belong to the **data source and
level-assembly layer**, not the interaction layer:

- **Flowing rows** (`record`, `computed-record`, `group-header`): Participate in
  sorting and filtering. `record` rows sort and filter directly;
  `computed-record` rows track their entity/children; `group-header` rows order
  by group sort and hide when their group is empty (or remain as context when a
  descendant matches). The data source puts them in order, last of all its
  steps: it filters, sorts, and then lays rows out as a tree or in groups.
- **Anchored rows** (`draft`, `summary`, `static`): Stay anchored to an explicit
  structural slot rather than sorting alongside records. Supported anchor scopes
  are **level boundaries** (level top or bottom — e.g. opening/closing balances,
  grand totals, footers, drafts) and **group boundaries** (group footer
  subtotals). `draft` rows stand below the level's own rows, also in a tree or
  in groups: there is one entry row for a level and none for each group, and a
  new child or a new row of a group goes to its place with the first answer
  after it is saved. They remain visible under filters so users can continue
  entering data. The blank row and the unsaved new rows belong to the end of the
  list, so a list that comes in pages lists them on its last page only. A user
  takes a blank row for the end of the list, and on every page it would stand
  between the last row and the pager. There is one exception: when a save fills
  the last page, they stay listed there while the cursor is on one of them, so
  that the next key does not go into another row. `summary` and `static` rows
  are supplied or recomputed by the data source for the active view. The
  `summary` and `static` rows at depth 0 that end a level, such as a blank line
  and the grand total under it, stay below its drafts, and a saved new row goes
  above them. Any other stays where the data source put it. While a level lists
  no records, because it has none or a filter hides them all, its opening
  balance stands below the drafts too, with or without a closing one. The grid
  places drafts by the listed rows alone, and with no record listed it cannot
  tell an opening balance from a closing one.

### Interactive Utility Controls (Accessibility Boundary)

Level-level interactive controls — such as `"Load more..."` pagination buttons,
error/retry bars, or empty-state call-to-action buttons — are **not** tabular
rows and are not `static` (where `cursor: "none"` would make them unreachable by
keyboard). They should be rendered in level-level header/footer slots outside
the 2D row/cell matrix, participating in normal DOM tab order with standard
button and region ARIA semantics. The pager is one: a host places `LevelPager`
on its page, outside the grid.

---

## 5. Governance & Invariants

1. **Bijection between kinds and capability profiles**: Each of the six kinds
   maps to a unique `RowCapabilities` tuple. Never mint a new `RowKind` for a
   visual or domain variant — use `variant` instead. Mint a new `RowKind` only
   when a row genuinely requires a new combination of capability axes.
2. **No kind-branching in interaction logic**: Keyboard handlers, cursor
   traversal, selection, range math, edit controllers, cell activation, and
   disclosure handlers consume `RowCapabilities`, never `row.kind` directly.
   Only rendering, styling, and data-source / level-assembly mapping inspect
   `kind`.
3. **Compile-time exhaustiveness**: All mappings from `RowKind` must be total so
   adding or changing a kind is caught at compile time.
