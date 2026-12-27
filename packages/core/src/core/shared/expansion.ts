// Which rows are expanded, as one fact: what a row does by default, and the
// rows that do the opposite. The grid holds two, since they answer different
// questions of one row: whether its detail levels are shown, and whether the rows
// under it in its own level are listed. With one, to expand every parent of a tree
// would open and fetch every row's detail levels.
//
// Three layers answer for a row, the nearest first: whether it differs from
// its list, the list's own default if it had one set for all its rows, and
// the grid's default. A row that arrives later, or comes back after leaving
// the data, needs no bookkeeping: the same fact already answers for it.
//
// Names: a "list" here is the rows at one level path. "Expanded" says nothing
// of what a row expands to; the record that holds it says so
// (`GridState.detailsExpansion`, `GridState.rowExpansion`).

import type { LevelPath } from "./level-path";
import { levelPath, type RowId } from "./row-id";
import { PersistentMap } from "./persistent-map";
import type { SomeRows } from "./some-rows";

// ============================================================================
// Types
// ============================================================================

/** Which rows are expanded. By convention, only the functions here read its fields or make a new one. */
export type Expansion = {
  /** What a row does when neither it nor its list says otherwise. */
  readonly isExpandedByDefault: boolean;
  /** The lists whose rows were all set at once to other than the grid's default. */
  readonly defaultsByPath: PersistentMap<LevelPath, boolean>;
  /**
   * The rows that differ from their list's default, including rows the current
   * data lacks, by list, so that a list asks only of its own. There are only as
   * many as were set one at a time since their list's default was last set.
   */
  readonly exceptionsByPath: PersistentMap<LevelPath, PersistentMap<RowId, true>>;
};

// ============================================================================
// Constructors
// ============================================================================

/** The expansion in which every row does what `isExpandedByDefault` says. */
export function create(isExpandedByDefault: boolean): Expansion {
  return { isExpandedByDefault, defaultsByPath: PersistentMap.empty(), exceptionsByPath: PersistentMap.empty() };
}

// ============================================================================
// Reads
// ============================================================================

/** Whether a row is expanded. */
export function isExpanded(expansion: Expansion, rowId: RowId): boolean {
  const path = levelPath(rowId);
  return isExpandedByDefaultAt(expansion, path) !== (expansion.exceptionsByPath.get(path) ?? NO_EXCEPTIONS).has(rowId);
}

/** Whether no row of the list at `path` is collapsed, whichever rows it has, without asking of any. */
export function isEveryRowExpanded(expansion: Expansion, path: LevelPath): boolean {
  return isExpandedByDefaultAt(expansion, path) && !expansion.exceptionsByPath.has(path);
}

/**
 * Rows of the list at `path` among which are all that are expanded, whether or
 * not the data has them; or "all" when it costs less to ask each of its
 * `rowCount` rows.
 */
export function candidates(expansion: Expansion, path: LevelPath, rowCount: number): SomeRows<RowId> {
  if (isExpandedByDefaultAt(expansion, path)) return "all";
  const exceptions = expansion.exceptionsByPath.get(path) ?? NO_EXCEPTIONS;
  if (exceptions.size > rowCount) return "all";

  const rowIds: RowId[] = [];
  exceptions.forEach((_true, rowId) => rowIds.push(rowId));
  return rowIds;
}

/**
 * Whether every row of the list at `path` is expanded, or not, alike in
 * `before` and `after`. It compares the list's entries, not its rows, so it
 * may say no of a list whose rows were set and set back, which costs its
 * reader a walk and nothing else.
 */
export function isAlikeForList(before: Expansion, after: Expansion, path: LevelPath): boolean {
  return (
    isExpandedByDefaultAt(before, path) === isExpandedByDefaultAt(after, path) &&
    before.exceptionsByPath.get(path) === after.exceptionsByPath.get(path)
  );
}

// ============================================================================
// Updates
// ============================================================================

/** `expansion` with a row expanded, or not. */
export function withExpanded(expansion: Expansion, rowId: RowId, isExpanded: boolean): Expansion {
  const { exceptionsByPath } = expansion;
  const path = levelPath(rowId);
  const before = exceptionsByPath.get(path) ?? NO_EXCEPTIONS;
  const exceptions =
    isExpanded === isExpandedByDefaultAt(expansion, path) ? before.delete(rowId) : before.set(rowId, true);
  if (exceptions === before) return expansion;
  return {
    ...expansion,
    exceptionsByPath: exceptions.size === 0 ? exceptionsByPath.delete(path) : exceptionsByPath.set(path, exceptions),
  };
}

/**
 * `expansion` with every row of the list at `path` expanded, or not, including
 * rows it lacks now; with null, every row of every list. Only the list's own
 * rows: not those of the lists under them. The same object when every such row
 * already was.
 */
export function withAllExpanded(expansion: Expansion, path: LevelPath | null, areExpanded: boolean): Expansion {
  const { isExpandedByDefault, defaultsByPath, exceptionsByPath } = expansion;
  if (path === null) {
    const isAlready = isExpandedByDefault === areExpanded && defaultsByPath.size === 0 && exceptionsByPath.size === 0;
    return isAlready ? expansion : create(areExpanded);
  }
  if (isExpandedByDefaultAt(expansion, path) === areExpanded && !exceptionsByPath.has(path)) return expansion;
  return {
    isExpandedByDefault,
    // A list's own default is kept only where it differs from the grid's.
    defaultsByPath:
      areExpanded === isExpandedByDefault ? defaultsByPath.delete(path) : defaultsByPath.set(path, areExpanded),
    exceptionsByPath: exceptionsByPath.delete(path),
  };
}

// ============================================================================
// Internal
// ============================================================================

const NO_EXCEPTIONS: PersistentMap<RowId, true> = PersistentMap.empty();

/** What a row of the list at `path` does unless it is an exception. */
function isExpandedByDefaultAt({ isExpandedByDefault, defaultsByPath }: Expansion, path: LevelPath): boolean {
  return defaultsByPath.get(path) ?? isExpandedByDefault;
}
