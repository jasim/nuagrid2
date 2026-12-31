---
"@nuagrid2/core": minor
---

The package exports what a host needs to sort, filter and turn pages.

- Both entries export `cutPage`, which cuts one page out of a list in a host's
  own `fetch`, and `toggleSortInQuery`, for a host that draws its own sorting
  header.
- Both export the types `Query`, `SortDescriptor`, `PageRequest`, `PageAnswer`
  and `QueryColumn`, and the types of a filter: `LevelFilter`,
  `FilterCondition`, `FilterOperator`, `FilterType`, `FilterValue`,
  `ColumnFilter`, `FilterableColumn`, `FilterSelectOption` and `LookupKeyType`.
- `@nuagrid2/core/react` also exports `LevelPager` and `LevelPagerProps`.
