# Naming

Read this guide when naming or renaming anything: a type, function, field, tag,
file, module, or word in a comment.

These are the naming rules, as one numbered list in four groups. Each rule has
an example from `packages/core/src`.

**Words**

| #   | Rule                                                                                                                                                                                                                                                                                                                                               | Example in the code                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | One concept has one name in types, functions, files and comments. Look for the word before making one.                                                                                                                                                                                                                                             | `ListedRows`, `listedRows`, `topics.listedRows`                                                |
| 2   | Five sets of rows: matching, listed, loaded, mounted, in view. "Shown" is only for levels. An arrangement "includes" rows. Never "displayed", "visible", "drawn", "rendered".                                                                                                                                                                      | `ArrangementRule.isIncluded`                                                                   |
| 3   | A node is what the data source gave. A row is what the grid made of it; whether it changed is its node's identity, never an id. A row is a `rowKey` in its level and a `RowId` in the grid. A level is a `levelName` in the schema and a `LevelPath` in the data, which names it, and holds lists. (`row-ontology.md`, "Names of Levels and Rows") | `FetchAnswer.nodes`, `RowNode`; `LevelRow`; `RowId.create(path, namespace, rowKey)`; `ListRef` |
| 4   | "Child" is for what the schema declares. "Details" are the levels open under a row. "Tree" is for parent and child rows of one level.                                                                                                                                                                                                              | `childLevels`, `OpenLevels.detailsOf`, `TreeRowFacts`                                          |
| 5   | No abbreviations and no placeholder words (`apply`, `process`, `handle`, `helper`, `manager`, `utils`). `cn` is blessed as a standard React-wide convention for joining CSS class names.                                                                                                                                                           | `recomputeEffectsOfChangedLevels`, `cn`                                                        |

**Fields and tags**

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                             | Example                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 6   | A union is told apart by one tag, by role: `kind` for a change, notice, input, effect, result or topic; `ok` (`true` \| `false`) for a binary `*Result` or `*Reply` union (failure payload: omitted when none is needed, `problem` for a `string` message, `error` for an `Error`, or `refusal` for a `GridRefusal`, itself tagged by `why`); `do` for a command; `why` for a refusal; `status` for where something stands; `at` for the cursor. | `{ kind: "rows" }`, `{ ok: true, value }`, `{ do: "refetchWhenShown" }`, `{ why: "noSuchRow" }`, `LevelView.status` |
| 7   | A field that holds an id says so: `rowId`, `colId`, `rowKey`; one that holds a level's path is `path`. A bare `level` or `row` is the thing itself.                                                                                                                                                                                                                                                                                              | `GridCommand.rowId`, `GridCommand.path`                                                                             |
| 8   | A boolean starts with `is`, `has`, `can` or `are`. Nothing else does, except `ok` as the discriminant tag of binary `*Result` and `*Reply` unions (Rule 6).                                                                                                                                                                                                                                                                                      | `isStale`; the sets are `changedSlots`, not `isChanged`; `ParseResult.ok`                                           |
| 9   | A field that is not a boolean is not named like one.                                                                                                                                                                                                                                                                                                                                                                                             | `RowCapabilities.expansion`, not `expandable`                                                                       |
| 10  | A count says count, an index says of what, and older and newer values are `*Before` and `*After`.                                                                                                                                                                                                                                                                                                                                                | `topSummaryCount`, `chunkIndex`, `includedBefore`                                                                   |
| 11  | A literal is camelCase. Row kinds and what is written to the DOM are kebab-case; filter operators are as a URL has them. Constants are capitals.                                                                                                                                                                                                                                                                                                 | `"cellAndRow"`, `"computed-record"`, `ROW_KINDS`, `NO_NODES`                                                        |

**Functions**

| #   | Rule                                                                                                                 | Example                                                                    |
| --- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 12  | `create*` makes a value. Never `make*` or `construct*`.                                                              | `createGridState`, `RowId.createForEntity`                                 |
| 13  | `parse*` checks what comes from outside. `read` is for the runtime's current state.                                  | `parsePlainDate`, `parseNumber`                                            |
| 14  | `*Of` reads a part of what it is given.                                                                              | `ticketOf`, `columnKindOf`, `rowNodeOf`                                    |
| 15  | `with*` only builds a copy with one part different. A function that returns a value with its changes is not `with*`. | `withTableHoldingPlace`; `markStale`, `fetchStale`                         |
| 16  | Past tense for what the data source or host reported, an imperative for what the grid does.                          | `rowsFetched`, `rowsFetchFailed`; `refetchWhenShown`, `setDetailsExpanded` |
| 17  | `on*` is only for callbacks. What takes an effect's result is `record*`.                                             | `onDomNotice`; `recordRowsFetched`                                         |
| 18  | A host option that holds a function starts with a verb.                                                              | `getRowAttributes`, `formatLevelLabel`                                     |
| 19  | A parameter that is a function is named so it cannot be read as its result.                                          | `transitionSync`, `predicate`, `listener`                                  |
| 20  | Equality is `<type>Equals`; text form is `serialize*`.                                                               | `groupRowFactsEquals`, `LevelPath.serialize`                               |

**Types and modules**

| #   | Rule                                                                                                                                                                                                                    | Example                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 21  | The runtime's own unions start with `Grid`.                                                                                                                                                                             | `GridCommand`, `GridReply`, `GridRefusal`, `GridInput`, `GridChange`, `GridEffect`, `GridNotice` |
| 22  | What a module says it changed is `<Module>Change`. Its next value with its changes is `<Module>Transition`, a fixed-shape `readonly` object carrying the next slice value and `changes` (or `change` when at most one). | `SyncChange`, `SyncTransition`, `LevelsTransition`                                               |
| 23  | What `select` returns is a `*View`. A factory's options drop its verb. What can fail returns a `*Result`.                                                                                                               | `RowView`, `GridRuntimeOptions`, `ReplaceNodesResult`                                            |
| 24  | A module that owns a data type is called by its name, subject first, positional, without repeating the type's name. Its other types are imported by their own names.                                                    | `OpenLevels.isOpen(openLevels, path)`; `LevelsChange`, never `OpenLevels.LevelsChange`           |
| 25  | A step of the pipeline keeps a flat name. The package's public names are flat too.                                                                                                                                      | `transition`, `select`, `invalidatedBy`, `noticesOf`; `rowById = ListedRows.byId`                |
| 26  | Among grid ids, only `LevelPath` and `RowId` are branded; every other grid id is a plain number or string (ruling A). Validated external boundary value brands are permitted.                                           | `Stamp = number`, `TimeZone`                                                                     |
| 27  | Type parameters are plain words.                                                                                                                                                                                        | `Meta`, `Value`, `Row`                                                                           |

## Approved context-scoped terms

These terms intentionally carry distinct meanings in separate layers or
subsystems where the surrounding context keeps them unambiguous:

- **`draft`**: Domain `RowKind` `"draft"` (an unsaved provisional row) vs.
  mutable transition accumulator drafts (`GridDraft`, `createOpenLevelsDraft`).
- **`request`**: `DomRequest` (`core/notices`), `DataSync.requestsOut` /
  `effects.hasRequestOut`, `DataSource.fetch(request)`, and the `core/requests/`
  validation directory.
- **`cursor`**: `core/cursor` (the UI keyboard cursor) vs. lookup pagination
  tokens (`LookupSearchRequest.cursor` / `LookupSearchPage.nextCursor`).
- **`GridStructure` vs. `GridSchema` / `schema`**: `GridStructure` (and
  `ColumnStructure`) in `core/open-levels` is the minimal, framework-agnostic
  structural subset the pure core reads; `GridSchema` in `react/schema.ts` is
  the full React-layer schema extending `GridStructure`. `GridRuntime.schema`
  and `GridRuntimeOptions.schema` stay named `schema` because React callers pass
  `GridSchema` while headless Node callers pass `GridStructure`.
