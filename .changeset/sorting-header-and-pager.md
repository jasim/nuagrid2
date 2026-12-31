---
"@nuagrid2/core": minor
---

A user can sort a list by its column headers, and turn its pages.

- A press on the header of a column with `isSortable` sorts the level by it:
  ascending, then descending, then not at all. The header shows an arrow and has
  `aria-sort`, both from the sort that was asked for, so they change before the
  rows come. An open edit is saved first.
- `isSortable` is new on `ColumnSchema`, and is false when left out, also for a
  column preset. The data source does the sorting, so set it on the columns that
  yours can sort by. `createInMemoryDataSource` needs the `columns` of each
  level for that. The presets took the option before and did nothing with it, so
  a column that already has `isSortable: true` now has a header that sorts.
- `<LevelPager runtime={runtime} path={path} />` draws First, Previous, "Page 3
  of 12", Next and Last. The host places it on its page. Last and the count are
  there only when the answer has a `pageCount`. It draws nothing for a list that
  is not in pages, or has only one.
- ArrowDown on the last row focuses Next, and Enter there turns the page and
  gives focus to the first row of the new one. ArrowUp on the first row focuses
  Previous in the same way. The arrow key towards the rows goes back without
  turning the page. A pager pressed with the pointer keeps focus.
- A key by which a cell editor ends its edit is now kept from the browser. Enter
  would otherwise also press a button that took focus at that moment.

Breaking changes:

- `renderColumnHeader` and `renderColumnHeaderMenu` are removed from the column
  options. Nothing called them.
- These types are removed, as nothing used them: `GridLevelCommands`,
  `HeaderLevelState`, `HeaderColumn`, `ColumnHeaderProps`,
  `ColumnHeaderMenuProps`, `FilterBarOptions`, `PresetChromeOptions` and
  `ColumnPresetHeaderBehavior`. `ResolvedColumnPreset` has no `headerBehavior`:
  read `isSortable` from the column.
- A header has `data-sortable="true"` where its column can be sorted by, and no
  `data-sortable="false"` otherwise.
