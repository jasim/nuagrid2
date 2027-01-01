// Immutable row-expansion set represented as how the rows of the grid and of
// each level name start, per-level defaults, and per-row exceptions.
//
// `GridState` stores two independent `Expansion` values (`detailsExpansion` for
// master-detail child levels and `rowExpansion` for outline child rows within a
// level), so expanding every parent in a tree does not open and fetch every
// row's detail levels.
//
// `isExpanded` resolves a row through four layers (most specific first):
// 1. Whether `rowId` appears in its level's `exceptionsByPath` (inverting the
//    level's default).
// 2. The level's override in `defaultsByPath`, if present.
// 3. How the rows of its level name start, in `defaultsByLevelName`, if present.
// 4. The grid-wide `isExpandedByDefault`.
//
// Because expansion is stored by default + exceptions rather than per loaded
// row, rows that arrive later or reload after closing keep their setting with
// no extra bookkeeping.
//
// Example usage:
//
//   let exp = Expansion.create(false);
//   exp = Expansion.setRowExpanded(exp, rowId, true);
//   Expansion.isExpanded(exp, rowId); // true
//   exp = Expansion.setAllRowsExpanded(exp, path, true);

import { levelName, type LevelPath } from "./level-path";
import { levelPath, type RowId } from "./row-id";
import { PersistentMap } from "./persistent-map";
import type { SomeRows } from "./some-rows";

// ============================================================================
// Types
// ============================================================================

/** Immutable expansion state. Read and update `Expansion` only through the exported functions in this module. */
export type Expansion = {
  /** Default applied to any row whose level name, level and row ID have no override. */
  readonly isExpandedByDefault: boolean;
  /** How the rows of every level of a name start, for the level names that say so themselves. Never changed, and empty once every row of the grid was set. */
  readonly defaultsByLevelName: ReadonlyMap<string, boolean>;
  /** Per-level defaults set by `setAllRowsExpanded`, stored only where they differ from how the rows of the level start. */
  readonly defaultsByPath: PersistentMap<LevelPath, boolean>;
  /**
   * Rows whose state differs from their level's effective default, grouped by
   * `LevelPath` (may include rows not currently loaded). Cleared for a level
   * whenever `setAllRowsExpanded` resets that level.
   */
  readonly exceptionsByPath: PersistentMap<LevelPath, PersistentMap<RowId, true>>;
};

// ============================================================================
// Constructors
// ============================================================================

/** Creates an `Expansion` where every row starts as `defaultsByLevelName` has it for the name of its level, or else as `isExpandedByDefault`. */
export function create(
  isExpandedByDefault: boolean,
  defaultsByLevelName: ReadonlyMap<string, boolean> = new Map(),
): Expansion {
  return {
    isExpandedByDefault,
    defaultsByLevelName,
    defaultsByPath: PersistentMap.empty(),
    exceptionsByPath: PersistentMap.empty(),
  };
}

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when `rowId` is expanded. */
export function isExpanded(expansion: Expansion, rowId: RowId): boolean {
  const path = levelPath(rowId);
  return isExpandedByDefaultAt(expansion, path) !== (expansion.exceptionsByPath.get(path) ?? NO_EXCEPTIONS).has(rowId);
}

/** Returns `true` when rows in `path` are expanded until toggled: the last `setAllRowsExpanded` of the level, or else how they start. */
export function isExpandedByDefaultAt(expansion: Expansion, path: LevelPath): boolean {
  return expansion.defaultsByPath.get(path) ?? startsExpandedAt(expansion, path);
}

/** Returns `true` when every row in `path` (loaded or not) is expanded with no collapsed exceptions. */
export function isEveryRowExpanded(expansion: Expansion, path: LevelPath): boolean {
  return isExpandedByDefaultAt(expansion, path) && !expansion.exceptionsByPath.has(path);
}

/**
 * Returns a superset of all expanded `RowId`s in `path` (may include unloaded
 * rows), or `"all"` when the level defaults to expanded or has more exception
 * entries than `rowCount` (where scanning the level's rows is cheaper).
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
 * Fast reference check returning `true` when `path` has the same effective
 * default and the exact same exceptions map reference in `before` and `after`.
 * May return `false` if a row was toggled and toggled back (at worst causing
 * an extra reconciliation pass).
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

/** Returns an updated `Expansion` with `rowId` set to `isExpanded`, or `expansion` unchanged if already matching. */
export function setRowExpanded(expansion: Expansion, rowId: RowId, isExpanded: boolean): Expansion {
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

/** Returns an updated `Expansion` with each of `rowIds` expanded. */
export function expandRows(expansion: Expansion, rowIds: readonly RowId[]): Expansion {
  return rowIds.reduce((expanded, rowId) => setRowExpanded(expanded, rowId, true), expansion);
}

/**
 * Sets every row in `path` (loaded or not, without affecting descendant levels)
 * to `areExpanded`, or resets every level in the grid when `path` is `null`.
 * Returns `expansion` unchanged if every affected row already matches.
 */
export function setAllRowsExpanded(expansion: Expansion, path: LevelPath | null, areExpanded: boolean): Expansion {
  const { isExpandedByDefault, defaultsByLevelName, defaultsByPath, exceptionsByPath } = expansion;
  if (path === null) {
    const isAlready =
      isExpandedByDefault === areExpanded &&
      defaultsByLevelName.size === 0 &&
      defaultsByPath.size === 0 &&
      exceptionsByPath.size === 0;
    return isAlready ? expansion : create(areExpanded);
  }
  if (isExpandedByDefaultAt(expansion, path) === areExpanded && !exceptionsByPath.has(path)) return expansion;
  return {
    ...expansion,
    defaultsByPath:
      areExpanded === startsExpandedAt(expansion, path)
        ? defaultsByPath.delete(path)
        : defaultsByPath.set(path, areExpanded),
    exceptionsByPath: exceptionsByPath.delete(path),
  };
}

// ============================================================================
// Internal
// ============================================================================

/** Whether the rows in `path` start expanded. The name of the level is read out of the path only in a grid where some level says for itself, because this runs once for each row that has rows under it. */
function startsExpandedAt({ isExpandedByDefault, defaultsByLevelName }: Expansion, path: LevelPath): boolean {
  if (defaultsByLevelName.size === 0) return isExpandedByDefault;
  return defaultsByLevelName.get(levelName(path)) ?? isExpandedByDefault;
}

const NO_EXCEPTIONS: PersistentMap<RowId, true> = PersistentMap.empty();
