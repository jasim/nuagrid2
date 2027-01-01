// Tracks which master-detail levels are currently open, the query and page each
// asks its data source for, and the grid's static schema (`GridStructure`).
//
// Level lifecycle:
// - The root level opens in `create` and stays open until `closeAll`.
// - Detail levels under a row open together when `followRows` sees that row
//   expanded and mounted (or requested via `askedRowId` for an immediate fetch).
// - Collapsing a row leaves its detail levels open in a hidden state. Whether
//   an open level is shown is derived on demand by `isShown` (every ancestor
//   row above it is expanded and listed).
// - Detail levels close (together with any open levels beneath them) only when
//   their master row leaves the level or can no longer expand details. A row
//   that is no longer mounted keeps its detail levels open.
// - Each level keeps which positions of its rows are mounted. In a grid whose
//   renderer reports them, it opens with none.
// - A level's query and page last as long as the level is open, collapsed or
//   not. A level that closes and opens again starts from the initial ones of its
//   level name.
//
// Boundary: `OpenLevels` stores no row data, expansion flags, or fetch state.
// Callers supply `RowQuestions` or `ExpansionQuestions` callbacks so this
// module can query row presence and expansion without importing sibling slices.
//
// Naming: "child" refers to schema structure (`childLevels`, `LevelPath.child`),
// whereas "details" refers to the levels open under a specific row (`detailsOf`).
//
// Example lifecycle:
//
//   let levels = OpenLevels.create(structure);
//   const { openLevels, changes } = OpenLevels.followRows(levels, root, questions, "all");
//   const shown = OpenLevels.isShown(openLevels, childPath, questions);

import {
  capabilitiesFor,
  hasRowCheckboxes as levelHasRowCheckboxes,
  isNodeBackedLevelRow,
  LevelPath,
  PersistentMap,
  queryEquals,
  RowId,
  type CellActivation,
  type CellEditGesture,
  type ColId,
  type LevelOptions,
  type LevelRow,
  type PageRequest,
  type Query,
  type RowActivationGesture,
  type RowHeaderColumn,
  type SomeRows,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/**
 * Immutable registry of open levels and the grid's schema. Read and update
 * `OpenLevels` only through the exported functions in this module.
 */
export type OpenLevels = {
  readonly records: PersistentMap<LevelPath, LevelRecord>;
  /** Incremented whenever `followRows` opens or closes a level. */
  readonly revision: number;
  /** Fixed schema for the life of the grid. */
  readonly structure: GridStructure;
  /** Query that a level opens with, by level name. A level name that is absent opens with an empty query. */
  readonly initialQueries: Readonly<Record<string, Query>>;
  /** Page that a level opens with, by level name. A level name that is absent opens with page 1. */
  readonly initialPages: Readonly<Record<string, PageRequest>>;
  /**
   * Which rows of each level count as mounted, fixed for the life of the grid:
   * - `"all"`: every row of every level, including rows that arrive later.
   * - `"reported"`: those that `setMountedRows` last named for the level, and
   *   none before its first report.
   */
  readonly mountedRows: "all" | "reported";
};

/**
 * Positions of mounted rows among the listed rows of one level, from `from` up
 * to and not including `to`. No row is mounted when `to` equals `from`. `to` may
 * be past the end of the level, so that a row added there counts as mounted
 * without another report.
 */
export type MountedRange = { readonly from: number; readonly to: number };

/** Subset of the grid schema read by the core: level names, columns, child levels, options, and the row header. */
export type GridStructure = {
  readonly rootLevelName: string;
  /**
   * What the cursor stops on, in every level. With `"row"` it is never on a cell, so no
   * cell can be edited or be in a range, and the user's presses and keys select the rows
   * that the cursor comes to. Defaults to `"cell"`.
   */
  readonly cursorStopsOn?: "cell" | "row";
  readonly levels: Readonly<
    Record<
      string,
      {
        readonly columns: readonly ColumnStructure[];
        readonly childLevels: readonly string[];
        /** Omitted for levels with default options (no draft creation). */
        readonly options?: LevelOptions;
        /** Read only for whether the user selects rows with checkboxes. Omitted for levels without them. */
        readonly rowHeaderColumn?: RowHeaderColumn;
      }
    >
  >;
};

/** Subset of a column schema read by the core. */
export type ColumnStructure = {
  readonly id: ColId;
  /**
   * When `true`, this column renders the row's expansion control. Pressing
   * Space on a cell in this column toggles row expansion (or detail expansion
   * when the row has no child rows) and never enters typed text, even on a row
   * with nothing to expand. Pressing Enter does the same when the cell is not
   * editable and has no action. Defaults to `false`.
   */
  readonly hasExpansionControl?: boolean;
  /**
   * Present when the column is editable.
   * - `startsOn` lists the gestures that open a cell editor.
   * - `canEdit` says whether the user can edit the column's cell on `row`. It
   *   may read the row and nothing else, because the grid asks again only when
   *   the row changes. Omitted: on every row.
   */
  readonly edit?: {
    readonly startsOn: readonly CellEditGesture[];
    readonly canEdit?: (row: LevelRow) => boolean;
  };
  /** When `true`, Delete, Backspace and empty pasted text leave the column's cells as they are, because they may not be empty. Defaults to `false`. */
  readonly isBackspaceCellClearDisabled?: boolean;
  /** The action of the column's cells, which Enter and Space run. Omitted for columns without one. */
  readonly activation?: CellActivation;
};

/** Emitted by `followRows` for each level that opened or closed. */
export type LevelsChange =
  /** The level at `path` opened (together with any sibling detail levels under its master row). */
  | { readonly kind: "opened"; readonly path: LevelPath }
  /** The level at `path` closed because its master row (or an ancestor) left the data or lost detail expandability. */
  | { readonly kind: "closed"; readonly path: LevelPath };

/** Result of `followRows`. When nothing opened or closed, `openLevels` keeps its previous reference and `changes` is empty. */
export type LevelsTransition = { readonly openLevels: OpenLevels; readonly changes: readonly LevelsChange[] };

/** Narrow callback interface passed to `isShown` to ask about each master row above a path. */
export type ExpansionQuestions = {
  /** Returns `true` when `rowId` has its details expanded and is currently listed (returns `false` if hidden under a collapsed row). `isLevelMounted` asks as well that `rowId` is mounted. */
  areDetailsShownUnder(rowId: RowId): boolean;
};

/** Narrow callback interface passed to `followRows` so `OpenLevels` can query a level's rows and expansion state without importing `ListedRows` or `Expansion`. */
export type RowQuestions = {
  /** Returns the mounted, detail-expanded `RowId`s from `rowIds` (or across the whole level for `"all"`), in listed order. A row counts as mounted only while every master row above its level does. */
  mountedAndExpandedAmong(rowIds: SomeRows<RowId>): readonly RowId[];
  /** Returns `true` when `rowId` still exists in the level (listed or hidden) and can have detail levels, because returning `false` closes its open detail levels. */
  canExpandDetails(rowId: RowId): boolean;
};

// ============================================================================
// Constructors
// ============================================================================

/**
 * Creates an `OpenLevels` containing only the root level from `structure`,
 * starting at revision `0`. Every level that opens, the root included, starts
 * with the entry for its level name in `initialQueries` and `initialPages`, and
 * with every row mounted or none, as `mountedRows` says.
 */
export function create(
  structure: GridStructure,
  initialQueries: Readonly<Record<string, Query>> = {},
  initialPages: Readonly<Record<string, PageRequest>> = {},
  mountedRows: "all" | "reported" = "all",
): OpenLevels {
  const draft = createOpenLevelsDraft({
    records: PersistentMap.empty(),
    revision: -1, // Opening the root increments revision to 0.
    structure,
    initialQueries,
    initialPages,
    mountedRows,
  });
  draft.open(LevelPath.root(structure.rootLevelName));
  return draft.finish().openLevels;
}

// ============================================================================
// Reads
// ============================================================================

/** Returns the root level's `LevelPath`. */
export function rootPath(openLevels: OpenLevels): LevelPath {
  return LevelPath.root(openLevels.structure.rootLevelName);
}

/** Returns the revision counter, incremented each time `followRows` opens or closes at least one level. */
export function revision(openLevels: OpenLevels): number {
  return openLevels.revision;
}

/** Returns `true` when `path` is currently open (shown or hidden). */
export function isOpen(openLevels: OpenLevels, path: LevelPath): boolean {
  return openLevels.records.has(path);
}

/** Returns the query that the level at `path` asks for. The level must be open. */
export function queryOf(openLevels: OpenLevels, path: LevelPath): Query {
  return openRecordAt(openLevels, path).query;
}

/**
 * Returns `true` while the level at `path` asks with the query that it opened with, or
 * with an equal one. A person who filtered its rows has changed that, and then an empty
 * list means that nothing matches. The level must be open.
 */
export function hasInitialQuery(openLevels: OpenLevels, path: LevelPath): boolean {
  return queryEquals(queryOf(openLevels, path), initialQueryOf(openLevels, LevelPath.levelName(path)));
}

/** Returns the page that the level at `path` asks for. The level must be open. */
export function pageOf(openLevels: OpenLevels, path: LevelPath): PageRequest {
  return openRecordAt(openLevels, path).page;
}

/** Returns `true` in a grid created with `mountedRows: "all"`, whose renderer reports nothing. */
export function isEveryRowMounted(openLevels: OpenLevels): boolean {
  return openLevels.mountedRows === "all";
}

/** Returns what the user's presses and keys put the cursor on. */
export function cursorStopsOn({ structure }: OpenLevels): "cell" | "row" {
  return structure.cursorStopsOn ?? "cell";
}

/** Returns the positions of the mounted rows of the level at `path`, or `"all"`. The level must be open. */
export function mountedRowsOf(openLevels: OpenLevels, path: LevelPath): MountedRange | "all" {
  return openRecordAt(openLevels, path).mountedRows;
}

/** Returns every open `LevelPath`. Runs in `O(open levels)`. */
export function paths(openLevels: OpenLevels): readonly LevelPath[] {
  const found: LevelPath[] = [];
  openLevels.records.forEach((_level, path) => found.push(path));
  return found;
}

/** Returns every open descendant `LevelPath` under `rowIds` (or `"all"` rows) of `path` at any depth, parents before children. */
export function under(openLevels: OpenLevels, path: LevelPath, rowIds: SomeRows<RowId>): readonly LevelPath[] {
  const found: LevelPath[] = [];
  const add = (details: readonly LevelPath[]) => {
    for (const detail of details) {
      found.push(detail);
      openRecordAt(openLevels, detail).detailsByRow.forEach(add);
    }
  };
  const level = openLevels.records.get(path);
  if (rowIds === "all") level?.detailsByRow.forEach(add);
  else for (const rowId of rowIds) add(level?.detailsByRow.get(rowId) ?? NO_DETAILS);
  return found;
}

/**
 * Returns `true` when `row` can show or hide detail levels: `path` is open and
 * declares at least one child level, the row's kind supports toggle expansion
 * (`capabilitiesFor(kind).expansion === "toggle"`), and its data source did not
 * say that it has no details (`RowNode.hasDetails`).
 */
export function canExpandDetails(openLevels: OpenLevels, path: LevelPath, row: LevelRow): boolean {
  const level = openLevels.records.get(path);
  if (level === undefined || level.childLevels.length === 0) return false;
  if (capabilitiesFor(row.kind).expansion !== "toggle") return false;
  return !isNodeBackedLevelRow(row) || row.source.hasDetails !== false;
}

/** Returns `true` when `path` is open and its schema declares `childLevelName` under it. */
export function hasChildLevel(openLevels: OpenLevels, path: LevelPath, childLevelName: string): boolean {
  return openLevels.records.get(path)?.childLevels.includes(childLevelName) ?? false;
}

/** Returns `true` when the schema has every level that `path` names, each under the one before it, whether or not it is open. */
export function isInSchema(openLevels: OpenLevels, path: LevelPath): boolean {
  const above = LevelPath.parent(path);
  if (above === null) return path === rootPath(openLevels);
  const { parentPath, childLevelName } = above;
  return (
    isInSchema(openLevels, parentPath) &&
    openLevels.structure.levels[LevelPath.levelName(parentPath)].childLevels.includes(childLevelName)
  );
}

/** Returns `true` when the options of the level at `path` (open or closed) say that `gesture` opens its rows. */
export function canActivateRowsOn(openLevels: OpenLevels, path: LevelPath, gesture: RowActivationGesture): boolean {
  const options = openLevels.structure.levels[LevelPath.levelName(path)]?.options;
  return options?.activatesRowsOn?.includes(gesture) ?? false;
}

/** Returns the schema columns for `path` (open or closed) in schema order, or an empty array if the level name is not in `structure`. */
export function columnsOf(openLevels: OpenLevels, path: LevelPath): readonly ColumnStructure[] {
  return openLevels.structure.levels[LevelPath.levelName(path)]?.columns ?? NO_COLUMNS;
}

/** Returns the `ColumnStructure` for `colId` in `path` (open or closed), or `undefined` if not found. */
export function columnOf(openLevels: OpenLevels, path: LevelPath, colId: ColId): ColumnStructure | undefined {
  return columnsOf(openLevels, path).find((column) => column.id === colId);
}

/** Returns `true` when `structure` enables `canCreateDrafts` for `path`'s level name (callers must also check whether the data source allows writes on that level). */
export function canCreateDrafts(openLevels: OpenLevels, path: LevelPath): boolean {
  return openLevels.structure.levels[LevelPath.levelName(path)]?.options?.canCreateDrafts ?? false;
}

/** Returns `true` when the rows of `path` start with a checkbox. */
export function hasRowCheckboxes(openLevels: OpenLevels, path: LevelPath): boolean {
  return levelHasRowCheckboxes(openLevels.structure.levels[LevelPath.levelName(path)] ?? {});
}

/** Returns `true` when `path` is open and every ancestor master row up to the root satisfies `expansion.areDetailsShownUnder`. Runs in `O(depth)`. */
export function isShown(openLevels: OpenLevels, path: LevelPath, expansion: ExpansionQuestions): boolean {
  if (!openLevels.records.has(path)) return false;
  for (
    let masterRowId = RowId.masterOf(path);
    masterRowId !== null;
    masterRowId = RowId.masterOf(RowId.levelPath(masterRowId))
  ) {
    if (!expansion.areDetailsShownUnder(masterRowId)) return false;
  }
  return true;
}

/** Returns the open detail `LevelPath`s directly under `rowId` in schema order (shown or hidden), or an empty array if none are open. Keeps the same array reference while those details stay open. */
export function detailsOf(openLevels: OpenLevels, rowId: RowId): readonly LevelPath[] {
  return openLevels.records.get(RowId.levelPath(rowId))?.detailsByRow.get(rowId) ?? NO_DETAILS;
}

// ============================================================================
// Updates
// ============================================================================

/** Clears all open levels (including the root) during grid disposal without incrementing `revision`. */
export function closeAll(openLevels: OpenLevels): OpenLevels {
  return { ...openLevels, records: PersistentMap.empty() };
}

/**
 * Sets the query of the level at `path` and sets its page to 1, because a page
 * number of the old list means nothing in the new one. The level must be open.
 */
export function setQuery(openLevels: OpenLevels, path: LevelPath, query: Query): OpenLevels {
  const level = openRecordAt(openLevels, path);
  return { ...openLevels, records: openLevels.records.set(path, { ...level, query, page: FIRST_PAGE }) };
}

/** Sets the page of the level at `path` and keeps its query. The level must be open. */
export function setPage(openLevels: OpenLevels, path: LevelPath, page: PageRequest): OpenLevels {
  const level = openRecordAt(openLevels, path);
  return { ...openLevels, records: openLevels.records.set(path, { ...level, page }) };
}

/** Stores the positions of the mounted rows of the level at `path`, which must be open in a grid whose renderer reports them. */
export function setMountedRows(openLevels: OpenLevels, path: LevelPath, mountedRows: MountedRange): OpenLevels {
  const level = openRecordAt(openLevels, path);
  return { ...openLevels, records: openLevels.records.set(path, { ...level, mountedRows }) };
}

/**
 * Reconciles open detail levels under `rowIds` (or `"all"` rows) of `path`:
 * - Closes detail levels (and their descendants) for rows where
 *   `rows.canExpandDetails(rowId)` is now `false`.
 * - Opens detail levels for rows returned by
 *   `rows.mountedAndExpandedAmong(rowIds)`, and also for `askedRowId` even if it
 *   is collapsed, hidden or not mounted (used by `refetchImmediate`).
 * - Leaves already-open detail levels open when a row collapses or is no longer
 *   mounted.
 *
 * Cost is proportional to `rowIds.length`, or for `"all"` proportional to the
 * expanded candidates and rows that currently have open details.
 */
export function followRows(
  openLevels: OpenLevels,
  path: LevelPath,
  rows: RowQuestions,
  rowIds: SomeRows<RowId>,
  askedRowId: RowId | null = null,
): LevelsTransition {
  const level = openLevels.records.get(path);
  if (!level || level.childLevels.length === 0) return { openLevels, changes: [] };

  const ended: RowId[] = [];
  const endIfGone = (rowId: RowId) => {
    if (level.detailsByRow.has(rowId) && !rows.canExpandDetails(rowId)) ended.push(rowId);
  };
  if (rowIds === "all") level.detailsByRow.forEach((_details, rowId) => endIfGone(rowId));
  else rowIds.forEach(endIfGone);
  const expanded = rows.mountedAndExpandedAmong(rowIds);
  const wanted = askedRowId === null || expanded.includes(askedRowId) ? expanded : [...expanded, askedRowId];
  const opening = wanted.filter((rowId) => !level.detailsByRow.has(rowId) && rows.canExpandDetails(rowId));
  if (ended.length === 0 && opening.length === 0) return { openLevels, changes: [] };

  const draft = createOpenLevelsDraft(openLevels);
  draft.closeUnder(path, ended);
  draft.openUnder(path, opening);
  return draft.finish();
}

// ============================================================================
// Internal
// ============================================================================

const NO_DETAILS: readonly LevelPath[] = [];
const NO_COLUMNS: readonly ColumnStructure[] = [];
const NO_MOUNTED_ROWS: MountedRange = { from: 0, to: 0 };
const NO_QUERY: Query = {};
const FIRST_PAGE: PageRequest = { number: 1 };

type LevelRecord = {
  /** Child level names declared under this level in schema order. */
  readonly childLevels: readonly string[];
  /**
   * Open detail `LevelPath`s for each row that has opened details (shown or
   * hidden), in schema order. Stored per row so `detailsOf` returns the same
   * array reference while those details stay open.
   */
  readonly detailsByRow: PersistentMap<RowId, readonly LevelPath[]>;
  /** What the user or host last asked for, which the rows on screen may not answer yet. */
  readonly query: Query;
  readonly page: PageRequest;
  /** `"all"` for as long as the level is open in a grid whose `OpenLevels.mountedRows` is `"all"`, and otherwise the range last reported. */
  readonly mountedRows: MountedRange | "all";
};

/** Returns the record of the level at `path`, which the caller knows to be open. */
function openRecordAt(openLevels: OpenLevels, path: LevelPath): LevelRecord {
  return openLevels.records.get(path)!;
}

/** Returns the query that a level named `levelName` opens with. */
function initialQueryOf({ initialQueries }: OpenLevels, levelName: string): Query {
  return initialQueries[levelName] ?? NO_QUERY;
}

/** Mutable builder used inside `create` and `followRows` to open/close levels and collect `LevelsChange` entries. */
function createOpenLevelsDraft(openLevels: OpenLevels) {
  const { structure, initialPages, mountedRows } = openLevels;
  let { records } = openLevels;
  const changes: LevelsChange[] = [];
  let hasOpenedOrClosed = false;

  function open(path: LevelPath): LevelPath {
    const levelName = LevelPath.levelName(path);
    records = records.set(path, {
      childLevels: structure.levels[levelName]?.childLevels ?? [],
      detailsByRow: PersistentMap.empty(),
      query: initialQueryOf(openLevels, levelName),
      page: initialPages[levelName] ?? FIRST_PAGE,
      mountedRows: mountedRows === "all" ? "all" : NO_MOUNTED_ROWS,
    });
    changes.push({ kind: "opened", path });
    hasOpenedOrClosed = true;
    return path;
  }

  function close(details: readonly LevelPath[]): void {
    for (const path of details) {
      const level = records.get(path);
      if (!level) continue;
      records = records.delete(path);
      changes.push({ kind: "closed", path });
      hasOpenedOrClosed = true;
      level.detailsByRow.forEach(close);
    }
  }

  function openUnder(path: LevelPath, rowIds: readonly RowId[]): void {
    if (rowIds.length === 0) return;
    const level = records.get(path)!;
    let { detailsByRow } = level;
    for (const rowId of rowIds) {
      detailsByRow = detailsByRow.set(
        rowId,
        level.childLevels.map((name) => open(LevelPath.child(path, RowId.rowKey(rowId), name))),
      );
    }
    records = records.set(path, { ...level, detailsByRow });
  }

  function closeUnder(path: LevelPath, rowIds: readonly RowId[]): void {
    if (rowIds.length === 0) return;
    const level = records.get(path)!;
    let { detailsByRow } = level;
    for (const rowId of rowIds) {
      close(detailsByRow.get(rowId) ?? NO_DETAILS);
      detailsByRow = detailsByRow.delete(rowId);
    }
    records = records.set(path, { ...level, detailsByRow });
  }

  return {
    changes,
    open,
    openUnder,
    closeUnder,
    finish(): LevelsTransition {
      return {
        openLevels: {
          ...openLevels,
          records,
          revision: hasOpenedOrClosed ? openLevels.revision + 1 : openLevels.revision,
        },
        changes,
      };
    },
  };
}
