// The grid without a renderer: the runtime, and what a host needs to give it
// rows, send it commands and read its views. Nothing here imports React or CSS,
// so it also runs in Node.

export * from "./core/index";
export { createGridRuntime, type GridRuntime, type GridRuntimeOptions } from "./shell";
export type { GridCommand, GridRefusal, GridReply, GridStructure } from "./core/transition";
export {
  createInMemoryDataSource,
  type DataSource,
  type DataSourceLevel,
  type FetchAnswer,
  type InMemoryDataSource,
} from "./core/data-source";
// For a data source that keeps its rows in a node table: to change some of many, sort or filter.
export {
  arrange,
  createNodeTable,
  nodeAt,
  nodeCount,
  positionOf,
  rearrange,
  scanNodes,
  updateNodes,
  withTableHoldingPlace,
  type ArrangementRule,
  type NodeArrangement,
  type NodesVisitor,
  type NodeTable,
  type NodeTableOptions,
  type NodeTableResult,
} from "./core/node-table";
// To read the views of `topics.sequence` and `topics.rows`.
import { ListedRows } from "./core/listed-rows";

export const {
  byId: rowById,
  count: rowCount,
  refsBetween: rowRefsBetween,
  between: rowsBetween,
} = ListedRows;
export type { ListedRows, RowRef, RowSequence } from "./core/listed-rows";
export { topics, type Topic } from "./selectors";
