// Pure state-to-topic projector (`project`) and projection types for every `Topic`.
//
// Background:
// The grid keeps its state in immutable module-owned values (`DataSync`,
// `LevelRows`, `Levels`, `Cursor`). Renderers and hosts do not reach into
// those internal structures directly: they ask `project(state, topic)` for a
// narrow, flat projection tailored to one UI element (the grid, a level, a
// row, a cell, etc.).
//
// Where to use:
// - Passed as `project` to `createTopicWatchers` in `shell/runtime.ts`.
// - Called directly by `runtime.read(topic)` for uncached point-in-time reads.
// - Tested alongside `invalidatedBy` to uphold law 6 (topics are complete).
//
// How it works:
// - `TopicProjectionMap` is the single authoritative mapping from each
//   `Topic["t"]` tag to its projected type, enforced statically by `PROJECTORS`.
// - `project(state, topic)` dispatches on `topic.t` and performs a small, fixed
//   number of map lookups on `ProjectionState`.
// - Every projection is a flat record whose object/array fields (`LevelRow`,
//   `DisplayedRowSequence`, `DisplayedRows`, `RowSelection`, `details`, `edit`)
//   are handed out directly from the state without copying or allocating fresh
//   containers, so `shallowEqual` in `TopicWatchers` stays referentially stable.
// - Projecting a level or row that has ended returns `undefined` rather than
//   throwing, because React may render an unmounting child once more before
//   tearing it down.
//
// Why it is designed this way:
// - Keeping all projection logic in one pure module guarantees that a single
//   place knows which state fields feed each topic, making completeness checks
//   and shallow-equality stability straightforward to verify.

import {
  displayedRowById,
  type CellEditorStart,
  type ColId,
  type DisplayedRows,
  type DisplayedRowSequence,
  type LevelRow,
  type RowId,
} from "../core/shared";
import type { LevelId, Topic } from "./topics";

export type GridLife = "live" | "disposed";
export type RuntimeGridLife = GridLife | "faulted";

export type LoadPhase = "idle" | "loading" | "ready" | "refreshing" | "error";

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

export type CellEditProjection = {
  readonly id: number;
  readonly start: CellEditorStart;
};

export type GridProjection = {
  readonly life: GridLife;
  readonly rootLevel: LevelId;
  readonly hasUnsavedWork: boolean;
};

export type RuntimeGridProjection = Omit<GridProjection, "life"> & {
  readonly life: RuntimeGridLife;
};

export type LevelsProjection = {
  readonly revision: number;
};

export type CursorProjection =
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

export type LevelProjection = {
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

export type SelectionProjection = {
  readonly rows: RowSelection;
  readonly range: CellSelectionState | null;
};

export type RowProjection = {
  readonly row: LevelRow;
  readonly renderKey: RowId;
  readonly expanded: boolean;
  readonly detailsExpanded: boolean;
  readonly details: readonly LevelId[];
  readonly selected: boolean;
  readonly cursor: "none" | "row" | "cell";
  readonly write: RowWriteState | undefined;
  readonly updating: boolean;
};

export type RowDataProjection = Readonly<Record<ColId, unknown>>;

export type CellProjection = {
  readonly value: unknown;
  readonly write: CellWriteState | undefined;
  readonly isCursor: boolean;
  readonly inRange: boolean;
  readonly edit: CellEditProjection | null;
};

/** Authoritative mapping from each `Topic["t"]` tag to its projected type. */
export type TopicProjectionMap = {
  readonly grid: GridProjection;
  readonly levels: LevelsProjection;
  readonly cursor: CursorProjection;
  readonly level: LevelProjection | undefined;
  readonly sequence: DisplayedRowSequence | undefined;
  readonly rows: DisplayedRows | undefined;
  readonly selection: SelectionProjection | undefined;
  readonly row: RowProjection | undefined;
  readonly rowData: RowDataProjection | undefined;
  readonly cell: CellProjection | undefined;
};

/** Cursor facts exposed to `project`. Object fields are owned by Cursor so references stay stable. */
export type ProjectionCursor =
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
      readonly edit: CellEditProjection | null;
      /** Single-row selection set owned by Cursor for levels with `rowSelectionFollowsActiveRow`. */
      readonly activeRowSelection: RowSelection;
    };

/** Per-level facts exposed to `project` from DataSync, LevelRows, and Levels. */
export type ProjectionLevelState = {
  readonly status: LoadPhase;
  readonly error: Error | undefined;
  readonly abilities: LevelAbilities | null;
  readonly query: QuerySnapshot | null;
  readonly shownSort: readonly SortDescriptor[] | undefined;
  readonly totalCount: number | undefined;
  readonly updating: boolean;
  readonly epoch: number;
  readonly displayed: DisplayedRows;
  readonly sequence: DisplayedRowSequence;
  /** Column order index used to evaluate `CellProjection.inRange` in O(1). */
  readonly colIndexById: ReadonlyMap<ColId, number>;
  readonly rowSelection: RowSelection;
  readonly rowSelectionFollowsActiveRow?: boolean;
  readonly cellRange: CellSelectionState | null;
  /** Optional stable render key per row id (e.g., so a saved draft keeps its DOM element). */
  readonly renderKeys?: ReadonlyMap<RowId, RowId>;
  /** Master rows whose detail levels are currently expanded. */
  readonly detailsExpanded: ReadonlySet<RowId>;
  /** Child level ids per master row, in schema order. Owned by Levels for referential stability. */
  readonly childrenByRow: ReadonlyMap<RowId, readonly LevelId[]>;
  readonly rowWrites?: ReadonlyMap<RowId, RowWriteState>;
  readonly cellWrites?: ReadonlyMap<RowId, ReadonlyMap<ColId, CellWriteState>>;
};

/**
 * Minimal structural view of `GridState` required by `project`.
 * Each field maps directly to a state module's read accessor (Section 12).
 */
export type ProjectionState = {
  readonly life: GridLife;
  readonly rootLevel: LevelId;
  readonly hasUnsavedWork: boolean;
  readonly levelsRevision: number;
  readonly cursor: ProjectionCursor;
  readonly levels: ReadonlyMap<LevelId, ProjectionLevelState>;
};

const CURSOR_NONE: CursorProjection = Object.freeze({ at: "none" });
const EMPTY_DETAILS: readonly LevelId[] = Object.freeze([]);
const EMPTY_ROW_SELECTION: RowSelection = new Set<RowId>();

function effectiveRowSelection(
  state: ProjectionState,
  levelId: LevelId,
  level: ProjectionLevelState,
): RowSelection {
  if (!level.rowSelectionFollowsActiveRow) {
    return level.rowSelection;
  }
  return state.cursor.at !== "none" && state.cursor.level === levelId
    ? state.cursor.activeRowSelection
    : EMPTY_ROW_SELECTION;
}

function isCellInRange(
  level: ProjectionLevelState,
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

function projectGrid(state: ProjectionState): GridProjection {
  return {
    life: state.life,
    rootLevel: state.rootLevel,
    hasUnsavedWork: state.hasUnsavedWork,
  };
}

function projectLevels(state: ProjectionState): LevelsProjection {
  return { revision: state.levelsRevision };
}

function projectCursor(state: ProjectionState): CursorProjection {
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

function projectLevel(
  state: ProjectionState,
  levelId: LevelId,
): LevelProjection | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;
  const hasCursor = state.cursor.at !== "none" && state.cursor.level === levelId;
  return {
    status: level.status,
    error: level.error,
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

function projectSelection(
  state: ProjectionState,
  levelId: LevelId,
): SelectionProjection | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;

  return {
    rows: effectiveRowSelection(state, levelId, level),
    range: level.cellRange,
  };
}

function projectRow(
  state: ProjectionState,
  levelId: LevelId,
  rowId: RowId,
): RowProjection | undefined {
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

  const detailsExpanded = level.detailsExpanded.has(rowId);
  const details = detailsExpanded
    ? (level.childrenByRow.get(rowId) ?? EMPTY_DETAILS)
    : EMPTY_DETAILS;

  const selected = effectiveRowSelection(state, levelId, level).has(rowId);

  return {
    row,
    renderKey: level.renderKeys?.get(rowId) ?? row.id,
    expanded: "tree" in row && row.tree ? row.tree.expanded : false,
    detailsExpanded,
    details,
    selected,
    cursor,
    write: level.rowWrites?.get(rowId),
    updating: level.updating,
  };
}

function projectRowData(
  state: ProjectionState,
  levelId: LevelId,
  rowId: RowId,
): RowDataProjection | undefined {
  const level = state.levels.get(levelId);
  if (!level) return undefined;
  return displayedRowById(level.displayed, rowId)?.columns;
}

function projectCell(
  state: ProjectionState,
  levelId: LevelId,
  rowId: RowId,
  colId: ColId,
): CellProjection | undefined {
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

type ProjectorTable = {
  readonly [K in keyof TopicProjectionMap]: (
    state: ProjectionState,
    topic: Extract<Topic<unknown>, { readonly t: K }>,
  ) => TopicProjectionMap[K];
};

const PROJECTORS: ProjectorTable = {
  grid: (state) => projectGrid(state),
  levels: (state) => projectLevels(state),
  cursor: (state) => projectCursor(state),
  level: (state, topic) => projectLevel(state, topic.level),
  sequence: (state, topic) => state.levels.get(topic.level)?.sequence,
  rows: (state, topic) => state.levels.get(topic.level)?.displayed,
  selection: (state, topic) => projectSelection(state, topic.level),
  row: (state, topic) => projectRow(state, topic.level, topic.row),
  rowData: (state, topic) => projectRowData(state, topic.level, topic.row),
  cell: (state, topic) => projectCell(state, topic.level, topic.row, topic.col),
};

/**
 * Project a single topic from `state`.
 * Pure, O(1) map lookups; never allocates a new array/object for a field
 * owned by a state module.
 */
export function project<P>(state: ProjectionState, topic: Topic<P>): P {
  const fn = PROJECTORS[topic.t] as (
    s: ProjectionState,
    t: Topic<unknown>,
  ) => P;
  return fn(state, topic);
}

/** Typed topic constructors so callers infer `P` automatically from `project` / `subscribe`. */
export const topics = {
  grid: (): Topic<TopicProjectionMap["grid"]> => ({ t: "grid" }),
  levels: (): Topic<TopicProjectionMap["levels"]> => ({ t: "levels" }),
  cursor: (): Topic<TopicProjectionMap["cursor"]> => ({ t: "cursor" }),
  level: (level: LevelId): Topic<TopicProjectionMap["level"]> => ({
    t: "level",
    level,
  }),
  sequence: (level: LevelId): Topic<TopicProjectionMap["sequence"]> => ({
    t: "sequence",
    level,
  }),
  rows: (level: LevelId): Topic<TopicProjectionMap["rows"]> => ({
    t: "rows",
    level,
  }),
  selection: (level: LevelId): Topic<TopicProjectionMap["selection"]> => ({
    t: "selection",
    level,
  }),
  row: (level: LevelId, row: RowId): Topic<TopicProjectionMap["row"]> => ({
    t: "row",
    level,
    row,
  }),
  rowData: (
    level: LevelId,
    row: RowId,
  ): Topic<TopicProjectionMap["rowData"]> => ({
    t: "rowData",
    level,
    row,
  }),
  cell: (
    level: LevelId,
    row: RowId,
    col: ColId,
  ): Topic<TopicProjectionMap["cell"]> => ({
    t: "cell",
    level,
    row,
    col,
  }),
};
