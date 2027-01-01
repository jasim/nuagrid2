// Public entry point for `core/data-source`. Re-exports the `DataSource`
// contract, the in-memory implementation, and row layout helpers.

export {
  createInMemoryDataSource,
  type InMemoryDataSource,
  type InMemoryDataSourceOptions,
  type QueryColumn,
} from "./in-memory";
export { appendTotalRow, cutPage, layOutByGroups, layOutByParentKey, type GroupColumn } from "./lay-out";
export { commitEach } from "./commit-each";
export type { DataSource, FetchAnswer, LevelAbilities } from "./types";
