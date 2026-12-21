// Pure state-to-topic selectors (`select`) and UI view types (`*View`) for every `Topic`.
//
// Why this layer exists:
// 1. State is kept by concern; UI components are organized by visual tree. No
//    single part of the state holds everything one UI element needs: a
//    `<Cell>` needs its value from a row, and `isCursor` from the cursor.
//    `select(state, topic)` joins those
//    facts into a flat view shaped for each component (and passes through
//    existing references unchanged for `sequence`, `rows`, and `rowValues`).
// 2. Granular React re-renders (`useSyncExternalStore`).
//    If components subscribed to `GridState`, moving the cursor
//    or editing one cell would wake every visible cell. Instead, each component
//    subscribes to one narrow `Topic`, and `SnapshotStore` caches the flat
//    `*View` and gates wake-ups with `shallowEqual`—so moving the cursor wakes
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
//   array fields (`RowNode`, `RowSequence`, `ListedRows`,
//   `details`, the cursor's position) are passed through by reference so
//   `shallowEqual` in `SnapshotStore` stays referentially stable. A view holds
//   what the state holds, never an object made from it: a row view holds the
//   row's node, not a `LevelRow` made of it.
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

import { Cursor, type CursorPosition } from "../core/cursor";
import { DataSync } from "../core/data-sync";
import { ListedRows, type RowSequence } from "../core/listed-rows";
import { OpenLevels } from "../core/open-levels";
import {
  capabilitiesFor,
  Expansion,
  RowId,
  rowKindOf,
  type ColId,
  type Coord,
  type LevelPath,
  type LoadStatus,
  type RowNode,
} from "../core/shared";
import type { GridLife, GridState } from "../core/transition";
import type { Topic } from "./topics";

export type { GridLife };

export type GridView = {
  readonly life: GridLife;
  readonly hasUnsavedWork: boolean;
};

export type OpenLevelsView = {
  readonly revision: number;
};

/** Where the cursor is: the same object for as long as it stays there. */
export type CursorView = CursorPosition;

export type LevelView = {
  readonly status: LoadStatus;
  readonly error: Error | undefined;
  readonly rowCount: number;
};

export type RowView = {
  /** What the data source gave for the row: the same object while the row is unchanged. */
  readonly node: RowNode;
  /** The row has detail levels to show or hide. */
  readonly canExpandDetails: boolean;
  readonly isDetailsExpanded: boolean;
  /** Its detail levels in schema order. Empty while they are collapsed. */
  readonly details: readonly LevelPath[];
  /** The cursor is on the whole row. A cursor on one of its cells is that cell's. */
  readonly isCursor: boolean;
};

export type RowValuesView = Readonly<Record<ColId, unknown>>;

export type CellView = {
  readonly value: unknown;
  readonly isCursor: boolean;
  /**
   * The cell is the grid's one tab stop: the cursor's cell, or while there is
   * no cursor, the cell `tabStopWithoutCursor` says. A cursor on a whole row
   * is its row's tab stop, and no cell's.
   */
  readonly isTabStop: boolean;
};

/** Authoritative mapping from each `Topic["kind"]` tag to its selected view type. */
export type TopicViewMap = {
  readonly grid: GridView;
  readonly openLevels: OpenLevelsView;
  readonly cursor: CursorView;
  /** Excludes rows and cell values. */
  readonly level: LevelView | undefined;
  /** Row order, without cell values. Read it with `rowCount` and `rowRefsBetween`. */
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

const EMPTY_DETAILS: readonly LevelPath[] = Object.freeze([]);

function selectGrid(state: SelectorState): GridView {
  return {
    life: state.life,
    hasUnsavedWork: state.hasUnsavedWork,
  };
}

function selectOpenLevels(state: SelectorState): OpenLevelsView {
  return { revision: OpenLevels.revision(state.openLevels) };
}

function selectLevel(
  state: SelectorState,
  path: LevelPath,
): LevelView | undefined {
  const rows = state.rowsByLevel.get(path);
  if (!OpenLevels.isOpen(state.openLevels, path) || !rows) return undefined;
  const count = ListedRows.count(rows);

  const load = DataSync.loadAt(state.sync, path);
  return {
    status: load?.status ?? "initialLoading",
    error: load?.status === "initialError" || load?.status === "refreshError" ? load.error : undefined,
    rowCount: count,
  };
}

function selectRow(
  state: SelectorState,
  rowId: RowId,
): RowView | undefined {
  const node = nodeOf(state, rowId);
  if (!node) return undefined;

  const cursor = Cursor.positionOf(state.cursor);
  const canExpand = OpenLevels.canExpandDetails(state.openLevels, RowId.levelPath(rowId), rowKindOf(node));
  const isExpanded = canExpand && Expansion.isExpanded(state.detailsExpansion, rowId);
  return {
    node,
    canExpandDetails: canExpand,
    isDetailsExpanded: isExpanded,
    details: isExpanded ? OpenLevels.detailsOf(state.openLevels, rowId) : EMPTY_DETAILS,
    isCursor: cursor.at === "row" && cursor.rowId === rowId,
  };
}

function selectCell(
  state: SelectorState,
  rowId: RowId,
  colId: ColId,
): CellView | undefined {
  const node = nodeOf(state, rowId);
  if (!node) return undefined;

  const cursor = Cursor.positionOf(state.cursor);
  const isCursor = cursor.at === "cell" && cursor.rowId === rowId && cursor.colId === colId;
  return {
    value: node.values[colId],
    isCursor,
    isTabStop: isCursor || (cursor.at === "none" && isTabStopWithoutCursor(state, rowId, colId)),
  };
}

/**
 * The cell that is the grid's tab stop while there is no cursor, whether or
 * not there is one now: the first column's cell of the first row of the root
 * level that can hold the cursor on a cell. None for a root level with no
 * columns or no such row. Focus arriving there places the cursor. Costs a
 * read of each root row before that one.
 */
export function tabStopWithoutCursor(state: Pick<SelectorState, "openLevels" | "rowsByLevel">): Coord | undefined {
  const path = OpenLevels.rootPath(state.openLevels);
  const rows = state.rowsByLevel.get(path);
  const colId = OpenLevels.columnsOf(state.openLevels, path)[0]?.id;
  if (!rows || colId === undefined) return undefined;
  for (let position = 0; position < ListedRows.count(rows); position++) {
    const [row] = ListedRows.between(rows, position, position + 1);
    if (capabilitiesFor(row.kind).cursor !== "none") return { rowId: row.id, colId };
  }
  return undefined;
}

/** Whether the cell of `rowId` in `colId` is `tabStopWithoutCursor`'s: only a root row's cell in the first column is asked further. */
function isTabStopWithoutCursor(state: SelectorState, rowId: RowId, colId: ColId): boolean {
  const path = OpenLevels.rootPath(state.openLevels);
  if (RowId.levelPath(rowId) !== path || OpenLevels.columnsOf(state.openLevels, path)[0]?.id !== colId) return false;
  return tabStopWithoutCursor(state)?.rowId === rowId;
}

/** The node of a listed row, or undefined when it or its level has gone. */
function nodeOf(state: SelectorState, rowId: RowId): RowNode | undefined {
  const rows = state.rowsByLevel.get(RowId.levelPath(rowId));
  return rows && ListedRows.nodeById(rows, rowId);
}

type SelectorTable = {
  readonly [K in keyof TopicViewMap]: (
    state: SelectorState,
    topic: Extract<Topic<unknown>, { readonly kind: K }>,
  ) => TopicViewMap[K];
};

const SELECTORS: SelectorTable = {
  grid: (state) => selectGrid(state),
  openLevels: (state) => selectOpenLevels(state),
  cursor: (state) => Cursor.positionOf(state.cursor),
  level: (state, topic) => selectLevel(state, topic.path),
  rowSequence: (state, topic) => {
    const rows = state.rowsByLevel.get(topic.path);
    return rows && ListedRows.sequence(rows);
  },
  listedRows: (state, topic) => state.rowsByLevel.get(topic.path),
  row: (state, topic) => selectRow(state, topic.rowId),
  rowValues: (state, topic) => nodeOf(state, topic.rowId)?.values,
  cell: (state, topic) => selectCell(state, topic.rowId, topic.colId),
};

/**
 * Select a single topic view from `state`.
 * Pure, O(1) map lookups. Returns a flat record (fresh outer object is fine)
 * whose nested object/array fields are passed through by reference so
 * `shallowEqual` in `SnapshotStore` stays stable.
 */
export function select<V>(state: SelectorState, topic: Topic<V>): V {
  const selector = SELECTORS[topic.kind] as (
    state: SelectorState,
    topic: Topic<unknown>,
  ) => V;
  return selector(state, topic);
}

/** Typed topic constructors so callers infer `V` automatically from `select` / `subscribe`. */
export const topics = {
  grid: (): Topic<TopicViewMap["grid"]> => ({ kind: "grid" }),
  openLevels: (): Topic<TopicViewMap["openLevels"]> => ({ kind: "openLevels" }),
  cursor: (): Topic<TopicViewMap["cursor"]> => ({ kind: "cursor" }),
  level: (path: LevelPath): Topic<TopicViewMap["level"]> => ({ kind: "level", path }),
  rowSequence: (path: LevelPath): Topic<TopicViewMap["rowSequence"]> => ({ kind: "rowSequence", path }),
  listedRows: (path: LevelPath): Topic<TopicViewMap["listedRows"]> => ({ kind: "listedRows", path }),
  row: (rowId: RowId): Topic<TopicViewMap["row"]> => ({ kind: "row", rowId }),
  rowValues: (rowId: RowId): Topic<TopicViewMap["rowValues"]> => ({ kind: "rowValues", rowId }),
  cell: (rowId: RowId, colId: ColId): Topic<TopicViewMap["cell"]> => ({ kind: "cell", rowId, colId }),
};
