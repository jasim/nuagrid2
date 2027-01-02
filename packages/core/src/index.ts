// The grid without a renderer: the runtime, and what a host needs to give it
// rows, send it commands and read its views. Nothing here imports React or CSS,
// so it also runs in Node.

// What a host names levels, rows and cells by, and gives the grid as rows. The
// rest of `core/shared` is the core's own.
export {
  type CellActivation,
  type CellActivationContext,
  type CellEditGesture,
  type CellEditorStart,
  type CellWriteState,
  type ColId,
  type ColumnCopy,
  type CommitOperation,
  type CommitResult,
  type CommitTarget,
  type LevelPath,
  type LevelRow,
  type NodeUpdate,
  type OutsideRowsChange,
  type PageAnswer,
  type PageRequest,
  type PathEdge,
  type Query,
  type RowActivationGesture,
  type RowCapabilities,
  type RowKey,
  type RowKind,
  type RowNamespace,
  type GroupRowFacts,
  type InteractionOptions,
  type RowNode,
  type SomeRows,
  type SortDescriptor,
  type WriteAnswer,
  type WriteFailure,
  type WriteOutcome,
} from "./core/shared";
// For a host with a copy or a paste of its own.
export { rowsOfText, textOfCells } from "./core/copy";
// For a host that draws its own sorting header.
export { toggleSortInQuery } from "./core/shared";
import { LevelPath, RowId } from "./core/shared";

export const createChildPath = LevelPath.child;
export const pathEdgesOf = LevelPath.edges;
export const levelNameOf = LevelPath.levelName;
export const createRootPath = LevelPath.root;
export const createEntityRowId = RowId.createForEntity;
export const levelPathOf = RowId.levelPath;
export const rowKeyOf = RowId.rowKey;
export type { RowId } from "./core/shared";
export {
  createGridRuntime,
  type GridAwaitedReply,
  type GridEvents,
  type GridRuntime,
  type GridRuntimeOptions,
} from "./shell";
export type {
  CursorLocation,
  DomNotice,
  DomRequest,
  EditReport,
  FetchOutcome,
  FocusRowOutcome,
  GridCommand,
  GridRefusal,
  GridReply,
  GridStructure,
  MountedRange,
} from "./core/transition";
export type { CellRange } from "./core/cell-range";
export {
  appendTotalRow,
  createInMemoryDataSource,
  commitEach,
  cutPage,
  layOutByGroups,
  layOutByParentKey,
  type DataSource,
  type FetchAnswer,
  type GroupColumn,
  type InMemoryDataSource,
  type InMemoryDataSourceOptions,
  type LevelAbilities,
  type QueryColumn,
} from "./core/data-source";
// For a host that builds its own filter controls, and for a data source that reads `query.filter`.
export type {
  ColumnFilter,
  FilterableColumn,
  FilterCondition,
  FilterOperator,
  FilterSelectOption,
  FilterType,
  FilterValue,
  LevelFilter,
  LookupKeyType,
} from "./core/filter";
// For a host that makes a date or a timestamp for a `FilterValue` or a cell.
export { Temporal } from "./core/values";
// For a data source that keeps its rows in a node table: to change some of many, sort or filter.
import { NodeArrangement, NodeTable } from "./core/node-table";

export const createNodeTable = NodeTable.create;
export const nodeAt = NodeTable.at;
export const nodeCount = NodeTable.count;
export const nodePositionOf = NodeTable.positionOf;
export const scanNodes = NodeTable.scan;
export const updateNodes = NodeTable.update;
export const arrange = NodeArrangement.arrange;
export const rearrange = NodeArrangement.rearrange;
export const replaceTableHoldingRowsInPlace = NodeArrangement.replaceTableHoldingRowsInPlace;
export type {
  ArrangementRule,
  NodeArrangement,
  NodesVisitor,
  NodeTable,
  NodeTableOptions,
  NodeTableResult,
} from "./core/node-table";
// To read the views of `topics.rowSequence` and `topics.listedRows`.
import { ListedRows } from "./core/listed-rows";

export const rowById = ListedRows.byId;
export const rowCount = ListedRows.count;
export const rowReferencesBetween = ListedRows.referencesBetween;
export const rowsBetween = ListedRows.between;
export type { ListedRows, RowReference, RowSequence } from "./core/listed-rows";
export { topics, type FailedWritesView, type FailedWriteView, type SelectedRowsView, type Topic } from "./selectors";
