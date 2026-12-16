// Pure state-to-topic selectors (`select`) and UI view types (`*View`) for every `Topic`.
//
// Why this layer exists:
// 1. State is kept by concern; UI components are organized by visual tree. No
//    single part of the state holds everything one UI element needs: a
//    `<Cell>` needs its value from a row, and `isCursor` and `edit` from the
//    cursor. `select(state, topic)` joins those
//    facts into a flat view shaped for each component (and passes through
//    existing references unchanged for `sequence`, `rows`, and `rowData`).
// 2. Granular React re-renders (`useSyncExternalStore`).
//    If components subscribed to `GridState`, moving the cursor
//    or editing one cell would wake every visible cell. Instead, each component
//    subscribes to one narrow `Topic`, and `SnapshotStore` caches the flat
//    `*View` and gates wake-ups with `shallowEqual`—so moving the cursor wakes
//    only the two affected rows and two affected cells.
//
// Where to use:
// - Called by `shell/runtime.ts` (via `SnapshotStore`) for cached renderer
//   snapshots and directly by `runtime.read(topic)` for uncached reads.
//
// How it works:
// - `TopicViewMap` is the single authoritative mapping from each `Topic["t"]`
//   tag to its view type, enforced statically by `SELECTORS`.
// - `select(state, topic)` dispatches on `topic.t` and performs a small, fixed
//   number of map lookups on `SelectableState`.
// - Returns a flat record (fresh outer object is fine) whose nested object and
//   array fields (`LevelRow`, `DisplayedRowSequence`, `DisplayedRows`,
//   `details`, `edit`) are passed through by reference so
//   `shallowEqual` in `SnapshotStore` stays referentially stable.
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

import { loadAt } from "../core/data-sync";
import { displayedRow, displayedRows, rowSequence, type LevelRows } from "../core/level-rows";
import { canExpandDetails, detailsOf, levelInfo, levelsRevision, rootLevelOf } from "../core/levels";
import type {
  CellEdit,
  ColId,
  DisplayedRows,
  DisplayedRowSequence,
  LevelId,
  LevelRef,
  LevelRow,
  LoadStatus,
  RowId,
} from "../core/shared";
import type { GridState } from "../core/transition";
import type { Topic } from "./topics";

/** A grid takes commands while it is live. One that has faulted can only be disposed. */
export type GridLife = "live" | "faulted" | "disposed";

export type GridView = {
  readonly life: GridLife;
  readonly rootLevelId: LevelId;
  readonly hasUnsavedWork: boolean;
};

export type LevelsView = {
  readonly revision: number;
};

export type CursorView =
  | { readonly at: "none" }
  | {
      readonly at: "row";
      readonly levelId: LevelId;
      readonly rowId: RowId;
    }
  | {
      readonly at: "cell";
      readonly levelId: LevelId;
      readonly rowId: RowId;
      readonly colId: ColId;
      readonly edit: number | null;
    };

export type LevelView = {
  readonly status: LoadStatus;
  readonly error: Error | undefined;
  readonly rowCount: number;
  readonly hasCursor: boolean;
};

export type RowView = {
  readonly row: LevelRow;
  readonly isTreeExpanded: boolean;
  /** The row has detail levels to show or hide. */
  readonly canExpandDetails: boolean;
  readonly isDetailsExpanded: boolean;
  /** Its detail levels in schema order. Empty while they are collapsed. */
  readonly details: readonly LevelRef[];
  readonly cursor: "none" | "row" | "cell";
};

export type RowDataView = Readonly<Record<ColId, unknown>>;

export type CellView = {
  readonly value: unknown;
  readonly isCursor: boolean;
  readonly edit: CellEdit | null;
};

/** Authoritative mapping from each `Topic["t"]` tag to its selected view type. */
export type TopicViewMap = {
  readonly grid: GridView;
  readonly levels: LevelsView;
  readonly cursor: CursorView;
  /** Excludes rows and cell values. */
  readonly level: LevelView | undefined;
  /** Row order, without cell values. */
  readonly sequence: DisplayedRowSequence | undefined;
  /** Includes row data, so it changes with any cell in the level. */
  readonly rows: DisplayedRows | undefined;
  /** Includes row data, so it changes with any cell in the row. */
  readonly row: RowView | undefined;
  readonly rowData: RowDataView | undefined;
  readonly cell: CellView | undefined;
};

/**
 * What the selectors read of a state: all of it but its effects. A state is
 * never "faulted"; that is what the shell makes of one when `transition` throws.
 */
export type SelectableState = Omit<GridState, "life" | "effects"> & { readonly life: GridLife };

const CURSOR_NONE: CursorView = Object.freeze({ at: "none" });
const EMPTY_DETAILS: readonly LevelRef[] = Object.freeze([]);

function selectGrid(state: SelectableState): GridView {
  return {
    life: state.life,
    rootLevelId: rootLevelOf(state.levels),
    hasUnsavedWork: state.hasUnsavedWork,
  };
}

function selectLevels(state: SelectableState): LevelsView {
  return { revision: levelsRevision(state.levels) };
}

function selectCursor(state: SelectableState): CursorView {
  const { cursor } = state;
  switch (cursor.at) {
    case "none":
      return CURSOR_NONE;
    case "row":
      return {
        at: "row",
        levelId: cursor.levelId,
        rowId: cursor.rowId,
      };
    case "cell":
      return {
        at: "cell",
        levelId: cursor.levelId,
        rowId: cursor.rowId,
        colId: cursor.colId,
        edit: cursor.edit ? cursor.edit.id : null,
      };
  }
}

function selectLevel(
  state: SelectableState,
  levelId: LevelId,
): LevelView | undefined {
  const level = levelInfo(state.levels, levelId);
  const rows = state.rows.get(levelId);
  if (!level || !rows) return undefined;
  const rowCount = displayedRows(rows).rows.length;
  const hasCursor = state.cursor.at !== "none" && state.cursor.levelId === levelId;

  if (level.dataSourceLevel.status === "failed") {
    return { status: "initialError", error: level.dataSourceLevel.error, rowCount, hasCursor };
  }
  // Nothing is fetched for a level until its `DataSourceLevel` is received, which is soon.
  const load = loadAt(state.sync, level.path);
  return {
    status: load?.status ?? "initialLoading",
    error: load && "error" in load ? load.error : undefined,
    rowCount,
    hasCursor,
  };
}

function selectRow(
  state: SelectableState,
  levelId: LevelId,
  rowId: RowId,
): RowView | undefined {
  const row = rowOf(state, levelId, rowId);
  if (!row) return undefined;

  const { cursor } = state;
  const canExpand = canExpandDetails(state.levels, levelId, row);
  const details = canExpand ? detailsOf(state.levels, levelId, rowId) : null;
  return {
    row,
    isTreeExpanded: "tree" in row && row.tree ? row.tree.expanded : false,
    canExpandDetails: canExpand,
    isDetailsExpanded: details !== null,
    details: details ?? EMPTY_DETAILS,
    cursor:
      cursor.at !== "none" && cursor.levelId === levelId && cursor.rowId === rowId ? cursor.at : "none",
  };
}

function selectCell(
  state: SelectableState,
  levelId: LevelId,
  rowId: RowId,
  colId: ColId,
): CellView | undefined {
  const row = rowOf(state, levelId, rowId);
  if (!row) return undefined;

  const { cursor } = state;
  const cursorOnCell =
    cursor.at === "cell" && cursor.levelId === levelId && cursor.rowId === rowId && cursor.colId === colId
      ? cursor
      : null;
  return {
    value: row.columns[colId],
    isCursor: cursorOnCell !== null,
    edit: cursorOnCell ? cursorOnCell.edit : null,
  };
}

/** A displayed row, or undefined when it or its level has gone. */
function rowOf(state: SelectableState, levelId: LevelId, rowId: RowId): LevelRow | undefined {
  const rows = state.rows.get(levelId);
  return rows && displayedRow(rows, rowId);
}

/** The view `deriveView` makes of a level's rows, or undefined when the level has gone. */
function ofRows<V>(state: SelectableState, levelId: LevelId, deriveView: (rows: LevelRows) => V): V | undefined {
  const rows = state.rows.get(levelId);
  return rows && deriveView(rows);
}

type SelectorTable = {
  readonly [K in keyof TopicViewMap]: (
    state: SelectableState,
    topic: Extract<Topic<unknown>, { readonly t: K }>,
  ) => TopicViewMap[K];
};

const SELECTORS: SelectorTable = {
  grid: (state) => selectGrid(state),
  levels: (state) => selectLevels(state),
  cursor: (state) => selectCursor(state),
  level: (state, topic) => selectLevel(state, topic.levelId),
  sequence: (state, topic) => ofRows(state, topic.levelId, rowSequence),
  rows: (state, topic) => ofRows(state, topic.levelId, displayedRows),
  row: (state, topic) => selectRow(state, topic.levelId, topic.rowId),
  rowData: (state, topic) => rowOf(state, topic.levelId, topic.rowId)?.columns,
  cell: (state, topic) => selectCell(state, topic.levelId, topic.rowId, topic.colId),
};

/**
 * Select a single topic view from `state`.
 * Pure, O(1) map lookups. Returns a flat record (fresh outer object is fine)
 * whose nested object/array fields are passed through by reference so
 * `shallowEqual` in `SnapshotStore` stays stable.
 */
export function select<V>(state: SelectableState, topic: Topic<V>): V {
  const fn = SELECTORS[topic.t] as (
    s: SelectableState,
    t: Topic<unknown>,
  ) => V;
  return fn(state, topic);
}

/** Typed topic constructors so callers infer `V` automatically from `select` / `subscribe`. */
export const topics = {
  grid: (): Topic<TopicViewMap["grid"]> => ({ t: "grid" }),
  levels: (): Topic<TopicViewMap["levels"]> => ({ t: "levels" }),
  cursor: (): Topic<TopicViewMap["cursor"]> => ({ t: "cursor" }),
  level: (levelId: LevelId): Topic<TopicViewMap["level"]> => ({
    t: "level",
    levelId,
  }),
  sequence: (levelId: LevelId): Topic<TopicViewMap["sequence"]> => ({
    t: "sequence",
    levelId,
  }),
  rows: (levelId: LevelId): Topic<TopicViewMap["rows"]> => ({
    t: "rows",
    levelId,
  }),
  row: (levelId: LevelId, rowId: RowId): Topic<TopicViewMap["row"]> => ({
    t: "row",
    levelId,
    rowId,
  }),
  rowData: (
    levelId: LevelId,
    rowId: RowId,
  ): Topic<TopicViewMap["rowData"]> => ({
    t: "rowData",
    levelId,
    rowId,
  }),
  cell: (
    levelId: LevelId,
    rowId: RowId,
    colId: ColId,
  ): Topic<TopicViewMap["cell"]> => ({
    t: "cell",
    levelId,
    rowId,
    colId,
  }),
};
