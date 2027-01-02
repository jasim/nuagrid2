import "../styles.css";
import { ListedRows } from "../core/listed-rows";

export {
  NuagridRoot,
  type GridPresentation,
  type NuagridRootProps,
  type KeyInterceptor,
  type KeyPress,
} from "./NuagridRoot";
export { placePaste, type PlacedPaste, type SkippedText } from "./clipboard";
export {
  GridMenuItem,
  GridMenuLinkItem,
  GridMenuSeparator,
  type CellMenuContext,
  type CellMenuItemsRenderer,
} from "./CellMenu";
export type { ColumnWidthsByLevelName, ColumnWidthsListener } from "./column-resize";
export type { ColumnMenuContentRenderer, ColumnMenuContext } from "./ColumnMenu";
export { FailedWritesList, type FailedWritesListProps } from "./FailedWritesList";
export { LevelPager, type LevelPagerProps } from "./LevelPager";
export {
  GridRuntimeProvider,
  useGridRuntime,
  useOwnedGridRuntime,
  useTopic,
  type ReactGridRuntime,
} from "./grid-runtime";
export { createGridRuntime, type GridAwaitedReply, type GridEvents, type GridRuntimeOptions } from "../shell";
export type { CursorLocation, EditReport, FetchOutcome, GridCommand, GridRefusal, GridReply } from "../core/transition";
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
} from "../core/data-source";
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
} from "../core/filter";
// For a host that makes a date or a timestamp for a `FilterValue` or a cell.
export { Temporal } from "../core/values";
// For a data source that keeps its rows in a node table: to change some of many, sort or filter.
import { NodeArrangement, NodeTable } from "../core/node-table";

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
} from "../core/node-table";
// To read the views of `topics.rowSequence` and `topics.listedRows`.
export const rowById = ListedRows.byId;
export const rowCount = ListedRows.count;
export const rowReferencesBetween = ListedRows.referencesBetween;
export const rowsBetween = ListedRows.between;
export type { ListedRows, RowReference, RowSequence } from "../core/listed-rows";
export { topics, type FailedWritesView, type FailedWriteView, type SelectedRowsView, type Topic } from "../selectors";
export type { CellRange } from "../core/cell-range";
// For a host with a copy or a paste of its own.
export { rowsOfText, textOfCells } from "../core/copy";
export { ExpandableCellFrame, addExpansionControl } from "./cells/ExpandableCellFrame";
export type {
  ColumnSchema,
  GridSchema,
  LevelSchema,
  CellRenderProps,
  CellEditorProps,
  LevelSelectorProps,
  RowSelector,
  RowSelectorProps,
  VerticalAlign,
} from "./schema";
// For a host's own cell editor that draws a list outside its cell.
export { editorListAttributes } from "./internal/dom-targets";
// For a host that draws its own sorting header.
export { toggleSortInQuery } from "../core/shared";
// For a host that shows one row.
export type { FocusRowOutcome } from "../core/cursor";
// For a data source, whose levels are named by path.
import { LevelPath } from "../core/shared";

export const createChildPath = LevelPath.child;
export const pathEdgesOf = LevelPath.edges;
export const levelNameOf = LevelPath.levelName;
export const createRootPath = LevelPath.root;
export type { LevelPath, PathEdge } from "../core/shared";
export type {
  CellActivation,
  CellActivationContext,
  CellEditGesture,
  CellEditorStart,
  CellWriteState,
  ColumnCopy,
  CommitOperation,
  CommitResult,
  CommitTarget,
  LevelRow,
  RowCapabilities,
  RowKind,
  RowNamespace,
  NodeUpdate,
  OutsideRowsChange,
  PageAnswer,
  PageRequest,
  Query,
  RowActivationGesture,
  GroupRowFacts,
  InteractionOptions,
  RowNode,
  SomeRows,
  SortDescriptor,
  WriteAnswer,
  WriteFailure,
  WriteOutcome,
} from "../core/shared";
export * from "../column-preset";
