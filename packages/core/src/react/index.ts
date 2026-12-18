import "../styles.css";
import { ListedRows } from "../core/listed-rows";

export { Grid, GridRoot, type GridProps, type GridRootProps } from "./Grid";
export {
  GridRuntimeProvider,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  type ReactGridRuntime,
} from "./grid-runtime";
export { createGridRuntime, type GridRuntimeOptions } from "../shell";
export type { GridCommand, GridRefusal, GridReply } from "../core/transition";
export {
  createInMemoryDataSource,
  type DataSource,
  type DataSourceLevel,
  type FetchAnswer,
  type InMemoryDataSource,
} from "../core/data-source";
// For a data source that keeps its rows in a node table: to change some of many, sort or filter.
import { NodeArrangement, NodeTable } from "../core/node-table";

export const { create: createNodeTable, nodeAt, nodeCount, positionOf, scanNodes, updateNodes } = NodeTable;
export const { arrange, rearrange, withTableHoldingPlace } = NodeArrangement;
export type { ArrangementRule, NodeArrangement, NodesVisitor, NodeTable, NodeTableOptions, NodeTableResult } from "../core/node-table";
// To read the views of `topics.rowSequence` and `topics.listedRows`.
export const {
  byId: rowById,
  count: rowCount,
  refsBetween: rowRefsBetween,
  between: rowsBetween,
} = ListedRows;
export type { ListedRows, RowRef, RowSequence } from "../core/listed-rows";
export { topics, type Topic } from "../selectors";
export {
  ExpandableCellFrame,
  withDetailsExpansionControl,
} from "./cells/ExpandableCellFrame";
export type {
  ColumnSchema,
  GridSchema,
  LevelSchema,
  CellRenderProps,
  CellEditorProps,
} from "./schema";
// For a data source, whose levels are named by path.
export { childPath, pathEdges, pathLevelName, rootPath, type LevelPath, type PathEdge } from "../core/shared";
export type {
  LevelRow,
  RowCapabilities,
  RowKind,
  RowNamespace,
  NodeUpdate,
  OutsideRowsChange,
  RowNode,
} from "../core/shared";
export * from "../column-preset";
