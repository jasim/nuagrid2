// Open levels: the levels that are open.
//
// The root is open for the life of the grid. A level under a row opens once
// the row is expanded and shown, or before that, hidden, when a host asks for
// its rows; the row's other levels open with it. It stays open when the row
// collapses: it is then hidden, with its rows. It closes only when its row
// leaves the data or can no longer have levels, and the levels below it close
// with it. This module knows nothing of what is in a level: it is told which
// rows came or went, and asks whether a row can have levels and whether it is
// expanded and listed, which the grid's expansion record and its rows say.
//
// Shown and hidden: a level is shown when every row above it is expanded and
// listed. That is not stored; `isShown` walks up the path.
//
// A level is named by its path, and at most one level is open at a path. One
// that closes and opens again is the same level, and is told apart from its
// earlier opening by nothing here: what it fetched or kept went when it closed.
//
// Names: "child" is for structure, the levels a schema declares under another
// and where they sit (`childLevels`, `LevelPath.child`). "Details" are the levels
// open under a row (`detailsOf`), shown or not.
//
// In this file: Types, then the functions others call (Constructors, Reads,
// Updates), then Internal, which only this file uses.

import {
  capabilitiesFor,
  LevelPath,
  PersistentMap,
  RowId,
  type CellEditGesture,
  type ColId,
  type LevelOptions,
  type RowKind,
  type SomeRows,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** Which levels are open. By convention, only the functions here read its fields or make a new one. */
export type OpenLevels = {
  readonly records: PersistentMap<LevelPath, LevelRecord>;
  /** Goes up whenever a level opens or closes. */
  readonly revision: number;
  /** Fixed for the life of the grid. */
  readonly structure: GridStructure;
};

/** The part of a grid schema the core reads: which levels exist, and how they nest. */
export type GridStructure = {
  readonly rootLevelName: string;
  readonly levels: Readonly<
    Record<
      string,
      {
        readonly columns: readonly ColumnStructure[];
        readonly childLevels: readonly string[];
        /** Left out for a level that takes no new rows. */
        readonly options?: LevelOptions;
      }
    >
  >;
};

/** The part of a column's schema the core reads. */
export type ColumnStructure = {
  readonly id: ColId;
  /**
   * True when this column's cells render the row's expansion control, so
   * pressing Space on a cell in this column expands or collapses the rows under
   * the row, or its detail levels where it has none, and so does Enter unless the
   * cell can be edited. Space there is never typed text, also on a row with
   * nothing to expand.
   * Defaults to false when omitted.
   */
  readonly hasExpansionControl?: boolean;
  /** Left out for a column whose cells the user cannot edit. `startsOn` is what opens an editor on one. */
  readonly edit?: { readonly startsOn: readonly CellEditGesture[] };
};

export type LevelsChange =
  /** It opened, with the other levels under its row. */
  | { readonly kind: "opened"; readonly path: LevelPath }
  /** It closed, for a row that went or of which a change is reported as well. */
  | { readonly kind: "closed"; readonly path: LevelPath };

/** The next value, the same object when nothing changed, and what changed. */
export type LevelsTransition = { readonly openLevels: OpenLevels; readonly changes: readonly LevelsChange[] };

/** What the levels ask of the rows above them. */
export type ExpansionQuestions = {
  /** Whether a row of any level has its details expanded and is listed. False for one that a collapsed row hides: the levels under it are not on screen. */
  areDetailsShownUnder(rowId: RowId): boolean;
};

/** What the levels under a level ask of its rows, which other parts of the state keep. */
export type RowQuestions = ExpansionQuestions & {
  /** Of `rowIds`, or of every row with "all": the ids of those that are listed and expanded, in the order they are listed. */
  expandedAmong(rowIds: SomeRows<RowId>): readonly RowId[];
  /** Whether a row can have levels under it. False for one that its level does not have, whose levels then close, and not for one that is only hidden. */
  canExpandDetails(rowId: RowId): boolean;
};

// ============================================================================
// Constructors
// ============================================================================

/** The root level alone. */
export function create(structure: GridStructure): OpenLevels {
  const draft = createOpenLevelsDraft({
    records: PersistentMap.empty(),
    revision: -1, // The root is there from the start, at revision 0.
    structure,
  });
  draft.open(LevelPath.root(structure.rootLevelName));
  return draft.finish().openLevels;
}

// ============================================================================
// Reads
// ============================================================================

/** The root level's path, which is open for the life of the grid. */
export function rootPath(openLevels: OpenLevels): LevelPath {
  return LevelPath.root(openLevels.structure.rootLevelName);
}

/** Goes up whenever a level opens or closes. */
export function revision(openLevels: OpenLevels): number {
  return openLevels.revision;
}

/** Whether a level is open at `path`. */
export function isOpen(openLevels: OpenLevels, path: LevelPath): boolean {
  return openLevels.records.has(path);
}

/** Every open level. Costs as much as there are of them. */
export function paths(openLevels: OpenLevels): readonly LevelPath[] {
  const found: LevelPath[] = [];
  openLevels.records.forEach((_level, path) => found.push(path));
  return found;
}

/** Every level open under some rows of a level, or under "all" of them, at any depth, parents before the levels under them. A row that is not there has none. */
export function under(openLevels: OpenLevels, path: LevelPath, rowIds: SomeRows<RowId>): readonly LevelPath[] {
  const found: LevelPath[] = [];
  const add = (details: readonly LevelPath[]) => {
    for (const detail of details) {
      found.push(detail);
      openLevels.records.get(detail)!.detailsByRow.forEach(add);
    }
  };
  const level = openLevels.records.get(path);
  if (rowIds === "all") level?.detailsByRow.forEach(add);
  else for (const rowId of rowIds) add(level?.detailsByRow.get(rowId) ?? NO_DETAILS);
  return found;
}

/** Whether a row of `kind` in the level at `path` has detail levels to show or hide. The one statement of the rule. */
export function canExpandDetails(openLevels: OpenLevels, path: LevelPath, kind: RowKind): boolean {
  const level = openLevels.records.get(path);
  return level !== undefined && level.childLevels.length > 0 && capabilitiesFor(kind).expansion === "toggle";
}

/** Whether the level at `path` is open, and the schema declares `childLevelName` under it. */
export function hasChildLevel(openLevels: OpenLevels, path: LevelPath, childLevelName: string): boolean {
  return openLevels.records.get(path)?.childLevels.includes(childLevelName) ?? false;
}

/** The columns the schema gives the level at `path`, open or not, in order; none for a level the schema does not have. */
export function columnsOf(openLevels: OpenLevels, path: LevelPath): readonly ColumnStructure[] {
  return openLevels.structure.levels[LevelPath.levelName(path)]?.columns ?? NO_COLUMNS;
}

/** The column `colId` of the level at `path`, open or not, or undefined when the schema gives it none. */
export function columnOf(openLevels: OpenLevels, path: LevelPath, colId: ColId): ColumnStructure | undefined {
  return columnsOf(openLevels, path).find((column) => column.id === colId);
}

/** Whether the schema says that the level at `path`, open or not, takes new rows. The data source must be able to write it too, which it says itself. */
export function canCreateDrafts(openLevels: OpenLevels, path: LevelPath): boolean {
  return openLevels.structure.levels[LevelPath.levelName(path)]?.options?.canCreateDrafts ?? false;
}

/** Whether the level at `path` is open, and every row above it expanded and listed. Costs as much as the levels above it. */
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

/** The detail levels open under a row, in schema order, shown or hidden; none when none are. The same list for as long as they stay open. */
export function detailsOf(openLevels: OpenLevels, rowId: RowId): readonly LevelPath[] {
  return openLevels.records.get(RowId.levelPath(rowId))?.detailsByRow.get(rowId) ?? NO_DETAILS;
}

// ============================================================================
// Updates
// ============================================================================

/** Closes every level, the root too, for a grid that has ended. */
export function closeAll(openLevels: OpenLevels): OpenLevels {
  return { ...openLevels, records: PersistentMap.empty() };
}

/**
 * The one way levels under rows open and close. Brings the levels under some
 * rows of a level, or under "all" of them, in step with those rows: closes
 * those of rows that went or can have none now, and opens those of rows that
 * are expanded, when the level is shown. A row that collapsed keeps its levels.
 * The levels under `askedRowId` open too, though it is collapsed or its level
 * is hidden: a host asks for the rows of one of them.
 * Costs as much as the rows named, or with "all" as the level's rows that may
 * be expanded and its rows that have levels.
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
  const expanded = isShown(openLevels, path, rows) ? rows.expandedAmong(rowIds) : NO_ROWS;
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
const NO_ROWS: readonly RowId[] = [];

type LevelRecord = {
  /** The levels a row of this one can open, in schema order. */
  readonly childLevels: readonly string[];
  /**
   * The open detail levels of each row that has them, expanded or collapsed, in schema order. They
   * follow from the row and `childLevels`; the list is kept so that it is the
   * same object for as long as they stay open, as a row's view needs.
   */
  readonly detailsByRow: PersistentMap<RowId, readonly LevelPath[]>;
};

/** Opens and closes levels on the way to the next `OpenLevels`, noting each. */
function createOpenLevelsDraft(openLevels: OpenLevels) {
  const { structure } = openLevels;
  let { records } = openLevels;
  const changes: LevelsChange[] = [];
  let hasOpenedOrClosed = false;

  function open(path: LevelPath): LevelPath {
    records = records.set(path, {
      childLevels: structure.levels[LevelPath.levelName(path)]?.childLevels ?? [],
      detailsByRow: PersistentMap.empty(),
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
