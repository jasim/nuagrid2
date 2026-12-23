import "../styles.css";
import { ListedRows } from "../core/listed-rows";

export { NuagridRoot, type NuagridRootProps, type KeyInterceptor, type KeyPress } from "./NuagridRoot";
export {
  GridRuntimeProvider,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  type ReactGridRuntime,
} from "./grid-runtime";
export { createGridRuntime, type AwaitedReply, type GridEvents, type GridRuntimeOptions } from "../shell";
export type { CursorLocation, FetchOutcome, GridCommand, GridRefusal, GridReply } from "../core/transition";
export {
  createInMemoryDataSource,
  type DataSource,
  type FetchAnswer,
  type InMemoryDataSource,
  type LevelAbilities,
} from "../core/data-source";
// For a data source that keeps its rows in a node table: to change some of many, sort or filter.
import { NodeArrangement, NodeTable } from "../core/node-table";

export const createNodeTable = NodeTable.create;
export const nodeAt = NodeTable.nodeAt;
export const nodeCount = NodeTable.nodeCount;
export const positionOf = NodeTable.positionOf;
export const scanNodes = NodeTable.scanNodes;
export const updateNodes = NodeTable.updateNodes;
export const arrange = NodeArrangement.arrange;
export const rearrange = NodeArrangement.rearrange;
export const withTableHoldingPlace = NodeArrangement.withTableHoldingPlace;
export type { ArrangementRule, NodeArrangement, NodesVisitor, NodeTable, NodeTableOptions, NodeTableResult } from "../core/node-table";
// To read the views of `topics.rowSequence` and `topics.listedRows`.
export const rowById = ListedRows.byId;
export const rowCount = ListedRows.count;
export const rowRefsBetween = ListedRows.refsBetween;
export const rowsBetween = ListedRows.between;
export type { ListedRows, RowRef, RowSequence } from "../core/listed-rows";
export { topics, type FailedWritesView, type FailedWriteView, type Topic } from "../selectors";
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
import { LevelPath } from "../core/shared";

export const childPath = LevelPath.child;
export const pathEdges = LevelPath.edges;
export const pathLevelName = LevelPath.levelName;
export const rootPath = LevelPath.root;
export type { LevelPath, PathEdge } from "../core/shared";
export type {
  CellWriteState,
  CommitOp,
  CommitResult,
  LevelRow,
  RowCapabilities,
  RowKind,
  RowNamespace,
  NodeUpdate,
  OutsideRowsChange,
  RowNode,
  SomeRows,
  WriteAnswer,
  WriteFailure,
} from "../core/shared";
export * from "../column-preset";
