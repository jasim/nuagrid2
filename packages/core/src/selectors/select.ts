// Pure state-to-topic selectors (`select`) and UI view types (`*View`) for every `Topic`.
//
// Why this layer exists:
// 1. State is kept by concern; UI components are organized by visual tree. No
//    single part of the state holds everything one UI element needs: a
//    `<Cell>` needs its value and its write's state from a row, and `isCursor`
//    and its edit from the cursor.
//    `select(state, topic)` joins those
//    facts into a flat view shaped for each component (and passes through
//    existing references unchanged for `rowSequence`, `listedRows`, and `rowValues`).
// 2. Granular React re-renders (`useSyncExternalStore`).
//    If components subscribed to `GridState`, moving the cursor
//    or editing one cell would wake every mounted cell. Instead, each component
//    subscribes to one narrow `Topic`, and `SnapshotStore` caches the flat
//    `*View` and gates wake-ups with `shallowEquals`—so moving the cursor wakes
//    only the two cells it left and came to (or the two rows, for a cursor
//    on a whole row).
//
// Where to use:
// - Called by `shell/runtime-shell.ts` (via `SnapshotStore`) for cached renderer
//   snapshots and directly by `runtime.read(topic)` for uncached reads.
//
// How it works:
// - `TopicViewMap` is the single authoritative mapping from each `Topic["kind"]`
//   tag to its view type, enforced statically by `SELECTORS`.
// - `select(state, topic)` dispatches on `topic.kind` and performs a small, fixed
//   number of map lookups on `SelectorState`.
// - Returns a flat record (fresh outer object is fine) whose nested object and
//   array fields (`RowNode`, `DraftRow`, `RowSequence`, `ListedRows`,
//   `details`, the cursor's location, the open edit's `opened`) are passed through by reference so
//   `shallowEquals` in `SnapshotStore` stays referentially stable. A view holds
//   what the state holds, never an object made from it: a row view holds the
//   row's source, not a `LevelRow` made of it. The entries of `failedWrites` are
//   the exception: each is made from its write once, and kept by it.
// - Selecting a level or row that has ended returns `undefined` rather than
//   throwing, because React may render an unmounting child once more before
//   tearing it down.
//
// This module depends on the state, and the state does not depend on how it is
// viewed. `invalidated-by.ts` says which topics a change to the state touches.
//
// Why it is colocated with `topics.ts`:
// - Keeping the views and the names they are invalidated by in one pure module
//   makes it easier to check that a change to a field a selector reads is
//   reported under the topics that show it.

import { cellRangeOf, isCellInRange, type CellRange } from "../core/cell-range";
import { Cursor, type CursorLocation, type OpenedEdit } from "../core/cursor";
import { DataSync, type FailedWrite } from "../core/data-sync";
import { ListedRows, type RowSequence } from "../core/listed-rows";
import { OpenLevels } from "../core/open-levels";
import {
  Expansion,
  isCellEditable,
  isNodeBackedLevelRow,
  depthOf,
  LevelPath,
  RowId,
  SelectedRows,
  type CellWriteState,
  type ColId,
  type DraftRow,
  type LoadStatus,
  type LevelRow,
  type NodeBackedLevelRow,
  type PageAnswer,
  type Query,
  type RowKey,
  type RowNode,
  type RowWriteState,
  type WriteFailure,
} from "../core/shared";
import type { GridLife, GridState } from "../core/transition";
import type { Topic } from "./topics";

// ============================================================================
// Types
// ============================================================================

export type { GridLife };

/** Authoritative mapping from each `Topic["kind"]` tag to its selected view type. */
export type TopicViewMap = {
  readonly grid: GridView;
  readonly openLevels: OpenLevelsView;
  readonly cursor: CursorView;
  readonly failedWrites: FailedWritesView;
  /** The range of highlighted cells, or the cursor's cell alone when there is no range. Null when the cursor is on no cell. */
  readonly cellRange: CellRange | null;
  readonly selectedRows: SelectedRowsView;
  /** How many rows are selected in one level, or in the whole grid. It costs next to nothing however many there are, and `selectedRows` goes through all of them at each change. */
  readonly selectedRowCount: number;
  /** Excludes rows and cell values. */
  readonly level: LevelView | undefined;
  /** Row order, without cell values. Read it with `rowCount` and `rowReferencesBetween`. */
  readonly rowSequence: RowSequence | undefined;
  /** Includes row data, so it changes with any cell in the level. Read it with `rowCount`, `rowsBetween` and `rowById`. */
  readonly listedRows: ListedRows | undefined;
  /** Includes row data, so it changes with any cell in the row. */
  readonly row: RowView | undefined;
  readonly rowValues: RowValuesView | undefined;
  readonly cell: CellView | undefined;
};

/**
 * What the selectors read of a state: all of it but its effects. A state is
 * never "faulted"; that is what the shell makes of one when `transition` throws.
 */
export type SelectorState = Omit<GridState, "life" | "effects"> & { readonly life: GridLife };

export type GridView = {
  readonly life: GridLife;
  /** A write waits, is being saved or has failed, or an edit is open: the user would lose it if the grid ended now. */
  readonly hasUnfinishedWrites: boolean;
};

export type OpenLevelsView = {
  readonly revision: number;
};

/** Where the cursor is: the same object for as long as it stays there. */
export type CursorView = CursorLocation;

/** The writes that failed, of every level, in the order the user made them. */
export type FailedWritesView = readonly FailedWriteView[];

/** A write that failed. Its level need not be open, nor its row be listed. The same object until the write is retried or leaves. */
export type FailedWriteView = {
  readonly path: LevelPath;
  /** Names the write in `retryWrite` and `cancelWrite`. */
  readonly writeId: number;
  /** What was to be saved: a cell's value, a new row, or the remove of one. */
  readonly kind: FailedWrite["kind"];
  /** For a new row, the key the grid gave it. */
  readonly rowKey: RowKey;
  /** Null for a whole row, one that is new or that was to be removed. */
  readonly colId: ColId | null;
  /** What was written to the cell. */
  readonly value: unknown;
  /** The row's values as last listed before the write, or a new row's own. */
  readonly rowValues: RowValuesView;
  readonly failure: WriteFailure;
};

/**
 * The selected rows of every level: those of one level together, in listed order,
 * and the levels in no particular order. It is a flat list of ids, each of which
 * holds the path of its level, so that two views of the same rows compare equal
 * element by element and a refetch that changes none wakes nobody.
 */
export type SelectedRowsView = readonly RowId[];

export type LevelView = {
  readonly status: LoadStatus;
  readonly error: Error | undefined;
  /** How many rows are listed, with the new rows and the entry row. */
  readonly rowCount: number;
  /** What the level asks its data source for, also while the rows on screen are still those of the query before. */
  readonly query: Query;
  /** Whether that is still the query that the level opened with, so that nobody has sorted or filtered it since. */
  readonly hasInitialQuery: boolean;
  /** Whether the level asks for another query or page than the rows on screen were fetched with, so that other rows are to take their place. False while the same list is read again, as after a save. */
  readonly isOtherListAsked: boolean;
  /** Which page the rows on screen are. Null when the data source gave them as the whole list, and before there are any. */
  readonly page: PageAnswer | null;
  /** Whether a row of the level shows its detail levels until someone toggles it, by the grid's option or by the last Expand All or Collapse All. */
  readonly areDetailsExpandedByDefault: boolean;
};

export type RowView = RowSourceView & {
  /** Where the save of the whole row stands, a new row's insert or a listed row's remove: it is being saved, which makes the row read-only, or was not saved, with why. Undefined when there is none. */
  readonly writeState: RowWriteState | undefined;
  /** Names that write in `retryWrite` and `cancelWrite`. */
  readonly writeId: number | undefined;
  /** The data source's last answer does not have the row, as when a filter leaves it out or someone removed it. It is listed only because the cursor is on it, or in a level under it, and goes when the cursor leaves. */
  readonly isListedForCursor: boolean;
  /** The row has detail levels to show or hide. */
  readonly canExpandDetails: boolean;
  readonly isDetailsExpanded: boolean;
  /** How far in the row stands in its level (`RowNode.depth`). 0 for a new row and the entry row. */
  readonly depth: number;
  /** Rows of its own level are under it, listed or not, and can be hidden. Then the expansion control and its keys are for these, and not for the detail levels. */
  readonly canExpandRow: boolean;
  /** Those rows are listed. False when there are none. */
  readonly isRowExpanded: boolean;
  /** Its detail levels in schema order. Empty while they are collapsed. */
  readonly detailPaths: readonly LevelPath[];
  /** The cursor is on the whole row. A cursor on one of its cells is that cell's. */
  readonly isCursor: boolean;
  /** The user can select it: it is a record or a new row, and not a heading, a total or the entry row, in a level whose options do not say that its rows cannot be. */
  readonly isSelectable: boolean;
  readonly isSelected: boolean;
};

export type RowValuesView = Readonly<Record<ColId, unknown>>;

export type CellView = {
  /** The row's own value, or that of the cell's write while there is one. */
  readonly value: unknown;
  /** Where the cell's newest write stands: it is being saved, or was not saved, with why. Undefined when the value is the row's own. */
  readonly writeState: CellWriteState | undefined;
  /** Names that write in `retryWrite` and `cancelWrite`. */
  readonly writeId: number | undefined;
  readonly isCursor: boolean;
  /** The cell is in the range of highlighted cells. False for every cell, the cursor's too, when there is no range. */
  readonly isInRange: boolean;
  /** The user can edit the cell: an editor opens on it by `openEdit`, and by those of the user's gestures that its column starts on. */
  readonly isEditable: boolean;
  /** The edit open on the cell: `editId` names it in the commands about it, and `start` says what opened it. What is typed in it is in no view. The same object until it ends. */
  readonly edit: OpenedEdit | null;
};

// ============================================================================
// Constructors
// ============================================================================

/** Typed topic constructors so callers infer `View` automatically from `select` / `subscribe`. */
export const topics = {
  grid: (): Topic<TopicViewMap["grid"]> => ({ kind: "grid" }),
  openLevels: (): Topic<TopicViewMap["openLevels"]> => ({ kind: "openLevels" }),
  cursor: (): Topic<TopicViewMap["cursor"]> => ({ kind: "cursor" }),
  failedWrites: (): Topic<TopicViewMap["failedWrites"]> => ({ kind: "failedWrites" }),
  cellRange: (): Topic<TopicViewMap["cellRange"]> => ({ kind: "cellRange" }),
  selectedRows: (): Topic<TopicViewMap["selectedRows"]> => ({ kind: "selectedRows" }),
  /** Of the level at `path`, or of the whole grid when `path` is `null`. */
  selectedRowCount: (path: LevelPath | null): Topic<TopicViewMap["selectedRowCount"]> => ({
    kind: "selectedRowCount",
    path,
  }),
  level: (path: LevelPath): Topic<TopicViewMap["level"]> => ({ kind: "level", path }),
  rowSequence: (path: LevelPath): Topic<TopicViewMap["rowSequence"]> => ({ kind: "rowSequence", path }),
  listedRows: (path: LevelPath): Topic<TopicViewMap["listedRows"]> => ({ kind: "listedRows", path }),
  row: (rowId: RowId): Topic<TopicViewMap["row"]> => ({ kind: "row", rowId }),
  rowValues: (rowId: RowId): Topic<TopicViewMap["rowValues"]> => ({ kind: "rowValues", rowId }),
  cell: (rowId: RowId, colId: ColId): Topic<TopicViewMap["cell"]> => ({ kind: "cell", rowId, colId }),
};

// ============================================================================
// Reads
// ============================================================================

/**
 * Select a single topic view from `state`.
 * Pure, O(1) map lookups. Returns a flat record (fresh outer object is fine)
 * whose nested object/array fields are passed through by reference so
 * `shallowEquals` in `SnapshotStore` stays stable.
 */
export function select<View>(state: SelectorState, topic: Topic<View>): View {
  const selector = SELECTORS[topic.kind] as (state: SelectorState, topic: Topic<unknown>) => View;
  return selector(state, topic);
}

// ============================================================================
// Internal
// ============================================================================

/** What a row is made of: the same object while the row is unchanged. The rows of kind "draft" are the new ones and the entry row. */
type RowSourceView =
  /** What the data source gave for the row, with the cells written since. */
  | { readonly kind: NodeBackedLevelRow["kind"]; readonly source: RowNode }
  | { readonly kind: "draft"; readonly source: DraftRow };

const EMPTY_DETAILS: readonly LevelPath[] = Object.freeze([]);

function selectGrid(state: SelectorState): GridView {
  return {
    life: state.life,
    hasUnfinishedWrites: DataSync.hasUnfinishedWrites(state.sync) || Cursor.editOf(state.cursor) !== null,
  };
}

function selectOpenLevels(state: SelectorState): OpenLevelsView {
  return { revision: OpenLevels.revision(state.openLevels) };
}

/** What each failed write shows, made once. A write never changes, so what is kept for one is what would be made again. */
const failedWriteViews = new WeakMap<FailedWrite, FailedWriteView>();

function viewOfFailedWrite(write: FailedWrite): FailedWriteView {
  let view = failedWriteViews.get(write);
  if (!view) failedWriteViews.set(write, (view = createFailedWriteView(write)));
  return view;
}

function createFailedWriteView(write: FailedWrite): FailedWriteView {
  const { id: writeId, path, state: failure } = write;
  switch (write.kind) {
    case "set":
      return {
        path,
        writeId,
        kind: write.kind,
        rowKey: write.operation.rowKey,
        colId: write.operation.colId,
        value: write.operation.value,
        rowValues: write.operation.valuesBefore,
        failure,
      };
    case "insert":
      return {
        path,
        writeId,
        kind: write.kind,
        rowKey: write.operation.rowKey,
        colId: null,
        value: undefined,
        rowValues: write.operation.values,
        failure,
      };
    case "remove":
      return {
        path,
        writeId,
        kind: write.kind,
        rowKey: write.operation.rowKey,
        colId: null,
        value: undefined,
        rowValues: write.removedRowValues,
        failure,
      };
  }
}

function selectLevel(state: SelectorState, path: LevelPath): LevelView | undefined {
  const rows = state.rowsByLevel.get(path);
  if (!OpenLevels.isOpen(state.openLevels, path) || !rows) return undefined;
  const load = DataSync.loadAt(state.sync, path);
  const error = load?.status === "error" ? load.error : undefined;
  const isFetchOut = load?.status === "fetching";
  const query = OpenLevels.queryOf(state.openLevels, path);
  return {
    status: ListedRows.isLoaded(rows) ? loadedStatusOf(isFetchOut, error) : error ? "initialError" : "initialLoading",
    error,
    rowCount: ListedRows.count(rows),
    query,
    hasInitialQuery: OpenLevels.hasInitialQuery(state.openLevels, path),
    isOtherListAsked: ListedRows.isOtherListAsked(rows, query, OpenLevels.pageOf(state.openLevels, path)),
    page: ListedRows.page(rows),
    areDetailsExpandedByDefault: Expansion.isExpandedByDefaultAt(state.detailsExpansion, path),
  };
}

/** The status of a level that has its rows. */
function loadedStatusOf(isFetchOut: boolean, error: Error | undefined): LoadStatus {
  if (error) return "refreshError";
  return isFetchOut ? "refreshing" : "ready";
}

function selectRow(state: SelectorState, rowId: RowId): RowView | undefined {
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  const row = rows && ListedRows.byId(rows, rowId);
  const sourceView = row && sourceViewOf(row);
  if (!sourceView) return undefined;

  const write = ListedRows.pendingRowAt(rows, rowId);
  const cursor = Cursor.locationOf(state.cursor);
  const canExpandDetails = OpenLevels.canExpandDetails(state.openLevels, RowId.levelPath(rowId), row);
  const isDetailsExpanded = canExpandDetails && Expansion.isExpanded(state.detailsExpansion, rowId);
  const canExpandRow = ListedRows.canExpandRow(rows, rowId);
  return {
    ...sourceView,
    depth: sourceView.kind === "draft" ? 0 : depthOf(sourceView.source),
    canExpandRow,
    isRowExpanded: canExpandRow && Expansion.isExpanded(state.rowExpansion, rowId),
    writeState: write?.state,
    writeId: write?.writeId,
    isListedForCursor: ListedRows.rowKeyListedForCursor(rows) === RowId.rowKey(rowId),
    canExpandDetails: canExpandDetails,
    isDetailsExpanded,
    detailPaths: isDetailsExpanded ? OpenLevels.detailsOf(state.openLevels, rowId) : EMPTY_DETAILS,
    isCursor: cursor.at === "row" && cursor.rowId === rowId,
    isSelectable:
      OpenLevels.areRowsSelectable(state.openLevels, RowId.levelPath(row.id)) && ListedRows.isSelectable(rows, row),
    isSelected: SelectedRows.isSelected(state.selectedRows, rowId),
  };
}

function selectSelectedRows({ selectedRows, rowsByLevel }: SelectorState): SelectedRowsView {
  return SelectedRows.paths(selectedRows).flatMap((path) => {
    const rows = rowsByLevel.get(path);
    return rows ? ListedRows.idsAmong(rows, SelectedRows.rowIdsIn(selectedRows, path)) : [];
  });
}

/** Undefined for a row that is made of neither a node nor a new row. A level lists none. */
function sourceViewOf(row: LevelRow): RowSourceView | undefined {
  if (row.kind === "draft") return { kind: row.kind, source: row.source };
  return isNodeBackedLevelRow(row) ? { kind: row.kind, source: row.source } : undefined;
}

function selectCell(state: SelectorState, rowId: RowId, colId: ColId): CellView | undefined {
  const path = RowId.levelPath(rowId);
  const rows = state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, rowId);
  if (!row) return undefined;

  const cursor = Cursor.locationOf(state.cursor);
  const isCursor = cursor.at === "cell" && cursor.rowId === rowId && cursor.colId === colId;
  const column = OpenLevels.columnOf(state.openLevels, path, colId);
  const canWriteLevel = state.writableLevelNames.includes(LevelPath.levelName(path));
  const write = ListedRows.pendingCellAt(rows, rowId, colId);
  return {
    value: row.values[colId],
    writeState: write?.state,
    writeId: write?.writeId,
    isCursor,
    isInRange: isCellInRange(state, rows, rowId, colId),
    isEditable:
      column !== undefined && isCellEditable(row, column, canWriteLevel, ListedRows.isRowBeingSaved(rows, rowId)),
    edit: isCursor ? (Cursor.editOf(state.cursor)?.opened ?? null) : null,
  };
}

/** A loaded row, or undefined when it or its level has gone. */
function rowOf(state: SelectorState, rowId: RowId): LevelRow | undefined {
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  return rows && ListedRows.byId(rows, rowId);
}

type SelectorTable = {
  readonly [Kind in keyof TopicViewMap]: (
    state: SelectorState,
    topic: Extract<Topic<unknown>, { readonly kind: Kind }>,
  ) => TopicViewMap[Kind];
};

const SELECTORS: SelectorTable = {
  grid: (state) => selectGrid(state),
  openLevels: (state) => selectOpenLevels(state),
  cursor: (state) => Cursor.locationOf(state.cursor),
  failedWrites: (state) => DataSync.failedWrites(state.sync).map(viewOfFailedWrite),
  cellRange: (state) => cellRangeOf(state),
  selectedRows: (state) => selectSelectedRows(state),
  selectedRowCount: (state, topic) => SelectedRows.count(state.selectedRows, topic.path),
  level: (state, topic) => selectLevel(state, topic.path),
  rowSequence: (state, topic) => {
    const rows = state.rowsByLevel.get(topic.path);
    return rows && ListedRows.sequence(rows);
  },
  listedRows: (state, topic) => state.rowsByLevel.get(topic.path),
  row: (state, topic) => selectRow(state, topic.rowId),
  rowValues: (state, topic) => rowOf(state, topic.rowId)?.values,
  cell: (state, topic) => selectCell(state, topic.rowId, topic.colId),
};
