// Pure state-to-topic selectors (`select`) and UI view types (`*View`) for every `Topic`.
//
// Why this layer exists:
// 1. State is normalized by concern; UI components are organized by visual tree.
//    The core keeps its facts in four independent modules (`DataSync`,
//    `LevelRows`, `Levels`, `Cursor`) that do not import each other. No single
//    module holds everything one UI element needs—for example, a `<Cell>` needs
//    `value` and `inRange` from `LevelRows`, `isCursor` and `edit` from
//    `Cursor`, and `write` from `DataSync`. `select(state, topic)` joins those
//    facts into a flat view shaped for each component (and passes through
//    existing references unchanged for `sequence`, `rows`, and `rowData`).
// 2. Granular React re-renders (`useSyncExternalStore`).
//    If components subscribed to `GridState` or `LevelState`, moving the cursor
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
//   `RowSelection`, `details`, `edit`) are passed through by reference so
//   `shallowEqual` in `SnapshotStore` stays referentially stable.
// - Selecting a level or row that has ended returns `undefined` rather than
//   throwing, because React may render an unmounting child once more before
//   tearing it down.
//
// Why it is colocated with `topics.ts` (and future `invalidatedBy`):
// - Keeping all view assembly and invalidation rules in one pure module makes
//   it straightforward to verify that every field a selector reads is covered
//   by its invalidation scopes and remains shallow-equal stable.

import {
  capabilitiesFor,
  displayedRowById,
  isDetailsExpanded,
  type CellEditorStart,
  type ColId,
  type DetailsExpansion,
  type DisplayedRows,
  type DisplayedRowSequence,
  type GridPath,
  type LevelRow,
  type RowId,
} from "../core/shared";
import type { LevelId, Topic } from "./topics";

// TEMPORARY (pre-core): The domain types below are defined here only until
// their owning core modules exist. Replace with imports once implemented:
// - `GridLife` -> `core/transition` (`GridState`)
// - `LevelLoad`, `LoadPhase`, `Stamp`, `WriteState`, `CellWriteState`, `RowWriteState` -> `core/data-sync` (or `core/shared`)
// - `SortDescriptor`, `LevelAbilities`, `QuerySnapshot` -> `core/levels` (or `core/shared`)
// - `RowSelection`, `CellRangeCoord`, `CellSelectionState` -> `core/level-rows` (or `core/shared`)
export type GridLife = "live" | "disposed";
export type RuntimeGridLife = GridLife | "faulted";

/** Names one fetch of one grid. A later fetch has a greater stamp. */
export type Stamp = number;

/**
 * Where a level's rows stand. Until a fetch has brought some it is "initial";
 * after that a fetch that is out or has failed leaves them as they were.
 */
export type LevelLoad =
  | { readonly status: "initialLoading" | "refreshing"; readonly fetch: Stamp }
  | { readonly status: "ready" }
  | { readonly status: "initialError" | "refreshError"; readonly error: Error };

export type LoadPhase = LevelLoad["status"];

export type SortDescriptor = {
  readonly colId: ColId;
  readonly direction: "asc" | "desc";
};

export type LevelAbilities = {
  readonly canWrite: boolean;
  readonly canSort: boolean;
  readonly canFilter: boolean;
  readonly canGroup: boolean;
  readonly canPage: boolean;
};

export type QuerySnapshot = {
  readonly sort?: readonly SortDescriptor[];
  readonly filter?: unknown;
  readonly group?: unknown;
  readonly page?: { readonly number: number; readonly size: number };
};

export type RowSelection = ReadonlySet<RowId>;

export type CellRangeCoord = {
  readonly row: RowId;
  readonly col: ColId;
};

export type CellSelectionState = {
  readonly anchor: CellRangeCoord;
  readonly head: CellRangeCoord;
};

export type WriteState =
  | { readonly status: "pending" }
  | { readonly status: "rejected"; readonly reason: unknown }
  | { readonly status: "unconfirmed"; readonly reason?: unknown };

export type CellWriteState = WriteState;
export type RowWriteState = WriteState;

export type CellEditView = {
  readonly id: number;
  readonly start: CellEditorStart;
};

export type GridView = {
  readonly life: GridLife;
  readonly rootLevel: LevelId;
  readonly hasUnsavedWork: boolean;
};

export type RuntimeGridView = Omit<GridView, "life"> & {
  readonly life: RuntimeGridLife;
};

export type LevelsView = {
  readonly revision: number;
};

export type CursorView =
  | { readonly at: "none" }
  | {
      readonly at: "row";
      readonly level: LevelId;
      readonly row: RowId;
    }
  | {
      readonly at: "cell";
      readonly level: LevelId;
      readonly row: RowId;
      readonly col: ColId;
      readonly edit: number | null;
    };

export type LevelView = {
  readonly status: LoadPhase;
  readonly error: Error | undefined;
  readonly abilities: LevelAbilities | null;
  readonly query: QuerySnapshot | null;
  readonly shownSort: readonly SortDescriptor[] | undefined;
  readonly rowCount: number;
  readonly totalCount: number | undefined;
  readonly updating: boolean;
  readonly epoch: number;
  readonly hasCursor: boolean;
};

export type SelectionView = {
  readonly rows: RowSelection;
  readonly range: CellSelectionState | null;
};

/** A level under a row, and where it is in the data. */
export type DetailLevel = {
  readonly id: LevelId;
  readonly path: GridPath;
};

export type RowView = {
  readonly row: LevelRow;
  readonly expanded: boolean;
  /** The row has detail levels to show or hide. */
  readonly canExpandDetails: boolean;
  readonly detailsExpanded: boolean;
  /** Its detail levels in schema order. Empty while they are collapsed. */
  readonly details: readonly DetailLevel[];
  readonly selected: boolean;
  readonly cursor: "none" | "row" | "cell";
  readonly write: RowWriteState | undefined;
  readonly updating: boolean;
};

export type RowDataView = Readonly<Record<ColId, unknown>>;

export type CellView = {
  readonly value: unknown;
  readonly write: CellWriteState | undefined;
  readonly isCursor: boolean;
  readonly inRange: boolean;
  readonly edit: CellEditView | null;
};

/** Authoritative mapping from each `Topic["t"]` tag to its selected view type. */
export type TopicViewMap = {
  /** The shell adds "faulted" to the `life` that `select` gives. */
  readonly grid: RuntimeGridView;
  readonly levels: LevelsView;
  readonly cursor: CursorView;
  /** Excludes rows and cell values. */
  readonly level: LevelView | undefined;
  /** Row order, without cell values. */
  readonly sequence: DisplayedRowSequence | undefined;
  /** Includes row data, so it changes with any cell in the level. */
  readonly rows: DisplayedRows | undefined;
  readonly selection: SelectionView | undefined;
  /** Includes row data, so it changes with any cell in the row. */
  readonly row: RowView | undefined;
  readonly rowData: RowDataView | undefined;
  readonly cell: CellView | undefined;
};

// TEMPORARY (pre-core): `SelectableCursor`, `SelectableLevel`, and
// `SelectableState` are structural stand-ins for `GridState` so `selectors/`
// and `shell/` can be built and tested before the four core state modules exist.
// Delete all three once `GridState` lands in `core/transition/`, and update
// `select(state, topic)` (and its helpers below) to take `GridState` and read
// through `DataSync`, `LevelRows`, `Levels`, and `Cursor` accessors.

/** @deprecated TEMPORARY (pre-core): superseded by `CursorState` accessors. */
export type SelectableCursor =
  | { readonly at: "none" }
  | {
      readonly at: "row";
      readonly level: LevelId;
      readonly row: RowId;
      /** Single-row selection set owned by Cursor for levels with `rowSelectionFollowsActiveRow`. */
      readonly activeRowSelection: RowSelection;
    }
  | {
      readonly at: "cell";
      readonly level: LevelId;
      readonly row: RowId;
      readonly col: ColId;
      readonly edit: CellEditView | null;
      /** Single-row selection set owned by Cursor for levels with `rowSelectionFollowsActiveRow`. */
      readonly activeRowSelection: RowSelection;
    };

/** @deprecated TEMPORARY (pre-core): superseded by `DataSync`, `LevelRows`, and `Levels` accessors. */
export type SelectableLevel = {
  readonly load: LevelLoad;
  readonly abilities: LevelAbilities | null;
  readonly query: QuerySnapshot | null;
  readonly shownSort: readonly SortDescriptor[] | undefined;
  readonly totalCount: number | undefined;
  readonly updating: boolean;
  readonly epoch: number;
  readonly displayed: DisplayedRows;
  readonly sequence: DisplayedRowSequence;
  /** Column order index used to evaluate `CellView.inRange` in O(1). */
  readonly colIndexById: ReadonlyMap<ColId, number>;
  readonly rowSelection: RowSelection;
  readonly rowSelectionFollowsActiveRow?: boolean;
  readonly cellRange: CellSelectionState | null;
  /** The levels a row of this one can open, in schema order. */
  readonly childLevels: readonly string[];
  /** The open detail levels of each row that is expanded, in schema order. Owned by Levels for referential stability. */
  readonly detailsByRow: ReadonlyMap<RowId, readonly DetailLevel[]>;
  readonly rowWrites?: ReadonlyMap<RowId, RowWriteState>;
  readonly cellWrites?: ReadonlyMap<RowId, ReadonlyMap<ColId, CellWriteState>>;
};

/**
 * @deprecated TEMPORARY (pre-core): minimal structural stand-in for `GridState`.
 * Delete once `GridState` exists in `core/transition/`.
 */
export type SelectableState = {
  readonly life: GridLife;
  readonly rootLevel: LevelId;
  readonly hasUnsavedWork: boolean;
  readonly levelsRevision: number;
  readonly cursor: SelectableCursor;
  /** Which rows of any level show their detail levels. */
  readonly detailsExpansion: DetailsExpansion;
  readonly levels: { get(level: LevelId): SelectableLevel | undefined };
};

const CURSOR_NONE: CursorView = Object.freeze({ at: "none" });
const EMPTY_DETAILS: readonly DetailLevel[] = Object.freeze([]);
const EMPTY_ROW_SELECTION: RowSelection = new Set<RowId>();

function effectiveRowSelection(
  state: SelectableState,
  levelId: LevelId,
  level: SelectableLevel,
): RowSelection {
  if (!level.rowSelectionFollowsActiveRow) {
    return level.rowSelection;
  }
  return state.cursor.at !== "none" && state.cursor.level === levelId
    ? state.cursor.activeRowSelection
    : EMPTY_ROW_SELECTION;
}

function isCellInRange(
  level: SelectableLevel,
  rowId: RowId,
  colId: ColId,
): boolean {
  const range = level.cellRange;
  if (!range) return false;

  const rowIdx = level.displayed.rowIndexById.get(rowId);
  const anchorRowIdx = level.displayed.rowIndexById.get(range.anchor.row);
  const headRowIdx = level.displayed.rowIndexById.get(range.head.row);
  if (
    rowIdx === undefined ||
    anchorRowIdx === undefined ||
    headRowIdx === undefined
  ) {
    return false;
  }

  const minRow = Math.min(anchorRowIdx, headRowIdx);
  const maxRow = Math.max(anchorRowIdx, headRowIdx);
  if (rowIdx < minRow || rowIdx > maxRow) return false;

  const colIdx = level.colIndexById.get(colId);
  const anchorColIdx = level.colIndexById.get(range.anchor.col);
  const headColIdx = level.colIndexById.get(range.head.col);
  if (
    colIdx === undefined ||
    anchorColIdx === undefined ||
    headColIdx === undefined
  ) {
    return false;
  }

  const minCol = Math.min(anchorColIdx, headColIdx);
  const maxCol = Math.max(anchorColIdx, headColIdx);
  return colIdx >= minCol && colIdx <= maxCol;
}

/**
 * Whether a row has detail levels to show or hide. The one statement of the
 * rule: `RowView.canExpandDetails` shows it, and `setDetailsExpanded` refuses
 * a row by it. It is here because `core/transition` imports this module.
 */
export function canExpandDetails(level: Pick<SelectableLevel, "childLevels">, row: LevelRow): boolean {
  return level.childLevels.length > 0 && capabilitiesFor(row.kind).expandable === "toggle";
}

function selectGrid(state: SelectableState): GridView {
  return {
    life: state.life,
    rootLevel: state.rootLevel,
    hasUnsavedWork: state.hasUnsavedWork,
  };
}

function selectLevels(state: SelectableState): LevelsView {
  return { revision: state.levelsRevision };
}

function selectCursor(state: SelectableState): CursorView {
  const { cursor } = state;
  switch (cursor.at) {
    case "none":
      return CURSOR_NONE;
    case "row":
      return {
        at: "row",
        level: cursor.level,
        row: cursor.row,
      };
    case "cell":
      return {
        at: "cell",
        level: cursor.level,
        row: cursor.row,
        col: cursor.col,
        edit: cursor.edit ? cursor.edit.id : null,
      };
  }
}

function selectLevel(
  state: SelectableState,
  levelId: LevelId,
): LevelView | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;
  const hasCursor = state.cursor.at !== "none" && state.cursor.level === levelId;
  return {
    status: level.load.status,
    error: "error" in level.load ? level.load.error : undefined,
    abilities: level.abilities,
    query: level.query,
    shownSort: level.shownSort,
    rowCount: level.displayed.rows.length,
    totalCount: level.totalCount,
    updating: level.updating,
    epoch: level.epoch,
    hasCursor,
  };
}

function selectSelection(
  state: SelectableState,
  levelId: LevelId,
): SelectionView | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;

  return {
    rows: effectiveRowSelection(state, levelId, level),
    range: level.cellRange,
  };
}

function selectRow(
  state: SelectableState,
  levelId: LevelId,
  rowId: RowId,
): RowView | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;

  const row = displayedRowById(level.displayed, rowId);
  if (!row) return undefined;

  const cursor: "none" | "row" | "cell" =
    state.cursor.at !== "none" &&
    state.cursor.level === levelId &&
    state.cursor.row === rowId
      ? state.cursor.at
      : "none";

  const canExpand = canExpandDetails(level, row);
  const detailsExpanded = canExpand && isDetailsExpanded(state.detailsExpansion, rowId);
  const details = detailsExpanded
    ? (level.detailsByRow.get(rowId) ?? EMPTY_DETAILS)
    : EMPTY_DETAILS;

  const selected = effectiveRowSelection(state, levelId, level).has(rowId);

  return {
    row,
    expanded: "tree" in row && row.tree ? row.tree.expanded : false,
    canExpandDetails: canExpand,
    detailsExpanded,
    details,
    selected,
    cursor,
    write: level.rowWrites?.get(rowId),
    updating: level.updating,
  };
}

function selectRowData(
  state: SelectableState,
  levelId: LevelId,
  rowId: RowId,
): RowDataView | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;
  return displayedRowById(level.displayed, rowId)?.columns;
}

function selectCell(
  state: SelectableState,
  levelId: LevelId,
  rowId: RowId,
  colId: ColId,
): CellView | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;

  const row = displayedRowById(level.displayed, rowId);
  if (!row) return undefined;

  const cursorOnCell =
    state.cursor.at === "cell" &&
    state.cursor.level === levelId &&
    state.cursor.row === rowId &&
    state.cursor.col === colId
      ? state.cursor
      : null;

  return {
    value: row.columns[colId],
    write: level.cellWrites?.get(rowId)?.get(colId),
    isCursor: cursorOnCell !== null,
    inRange: isCellInRange(level, rowId, colId),
    edit: cursorOnCell ? cursorOnCell.edit : null,
  };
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
  level: (state, topic) => selectLevel(state, topic.level),
  sequence: (state, topic) => state.levels.get(topic.level)?.sequence,
  rows: (state, topic) => state.levels.get(topic.level)?.displayed,
  selection: (state, topic) => selectSelection(state, topic.level),
  row: (state, topic) => selectRow(state, topic.level, topic.row),
  rowData: (state, topic) => selectRowData(state, topic.level, topic.row),
  cell: (state, topic) => selectCell(state, topic.level, topic.row, topic.col),
};

/**
 * Select a single topic view from `state`.
 * Pure, O(1) map lookups. Returns a flat record (fresh outer object is fine)
 * whose nested object/array fields are passed through by reference so
 * `shallowEqual` in `SnapshotStore` stays stable.
 *
 * TEMPORARY (pre-core): `state` parameter type will change from
 * `SelectableState` to `GridState` once `core/transition/` exists.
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
  level: (level: LevelId): Topic<TopicViewMap["level"]> => ({
    t: "level",
    level,
  }),
  sequence: (level: LevelId): Topic<TopicViewMap["sequence"]> => ({
    t: "sequence",
    level,
  }),
  rows: (level: LevelId): Topic<TopicViewMap["rows"]> => ({
    t: "rows",
    level,
  }),
  selection: (level: LevelId): Topic<TopicViewMap["selection"]> => ({
    t: "selection",
    level,
  }),
  row: (level: LevelId, row: RowId): Topic<TopicViewMap["row"]> => ({
    t: "row",
    level,
    row,
  }),
  rowData: (
    level: LevelId,
    row: RowId,
  ): Topic<TopicViewMap["rowData"]> => ({
    t: "rowData",
    level,
    row,
  }),
  cell: (
    level: LevelId,
    row: RowId,
    col: ColId,
  ): Topic<TopicViewMap["cell"]> => ({
    t: "cell",
    level,
    row,
    col,
  }),
};
