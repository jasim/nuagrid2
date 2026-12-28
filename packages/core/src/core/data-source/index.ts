// Public entry point for `core/data-source`. Re-exports the `DataSource`
// contract, the in-memory implementation, and row layout helpers.

export { createInMemoryDataSource, type InMemoryDataSource, type InMemoryDataSourceOptions } from "./in-memory";
export { appendTotalRow, layOutByGroups, layOutByParentKey, type GroupColumn } from "./lay-out";
export type { DataSource, FetchAnswer, LevelAbilities } from "./types";
