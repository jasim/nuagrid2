// Immutable row-expansion set represented as a default for each level name,
// per-level defaults, and per-row exceptions.
//
// `GridState` stores two independent `Expansion` values (`detailsExpansion` for
// master-detail child levels and `rowExpansion` for outline child rows within a
// level), so expanding every parent in a tree does not open and fetch every
// row's detail levels.
//
// `isExpanded` resolves a row through three layers (most specific first):
// 1. Whether `rowId` appears in its level's `exceptionsByPath` (inverting the
//    level's default).
// 2. The level's own default in `defaultsByPath`, if its rows were all set at once.
// 3. The default of its level name in `defaultsByLevelName`.
//
// Because expansion is stored by default + exceptions rather than per loaded
// row, rows that arrive later or reload after closing keep their setting with
// no extra bookkeeping.
//
// Example usage:
//
//   let exp = Expansion.create({ orders: false, lines: true });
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
  /** Whether the rows of a level are expanded by default, for every level name of the grid. */
  readonly defaultsByLevelName: Readonly<Record<string, boolean>>;
  /** What `setAllRowsExpanded` last set for a level, which replaces the default of its level name. */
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

/** Creates an `Expansion` where the rows of each level start as `defaultsByLevelName` says for its level name. */
export function create(defaultsByLevelName: Readonly<Record<string, boolean>>): Expansion {
  return { defaultsByLevelName, defaultsByPath: PersistentMap.empty(), exceptionsByPath: PersistentMap.empty() };
}

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when `rowId` is expanded. */
export function isExpanded(expansion: Expansion, rowId: RowId): boolean {
  const path = levelPath(rowId);
  return isExpandedByDefaultAt(expansion, path) !== (expansion.exceptionsByPath.get(path) ?? NO_EXCEPTIONS).has(rowId);
}

/** Returns `true` when rows in `path` are expanded until toggled: the last `setAllRowsExpanded` of the level, or else the default of its level name. */
export function isExpandedByDefaultAt({ defaultsByLevelName, defaultsByPath }: Expansion, path: LevelPath): boolean {
  return defaultsByPath.get(path) ?? defaultsByLevelName[levelName(path)];
}

/** Returns `true` when every row in `path` (loaded or not) is expanded with no collapsed exceptions. */
export function isEveryRowExpanded(expansion: Expansion, path: LevelPath): boolean {
  return isEveryRowSetTo(expansion, path, true);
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
 * to `areExpanded`, or every row of every level when `path` is `null`. What was
 * set before for those rows is forgotten. Returns `expansion` unchanged when
 * every one of them is set so already.
 */
export function setAllRowsExpanded(expansion: Expansion, path: LevelPath | null, areExpanded: boolean): Expansion {
  if (isEveryRowSetTo(expansion, path, areExpanded)) return expansion;
  const { defaultsByLevelName, defaultsByPath, exceptionsByPath } = expansion;
  if (path === null) {
    const levelNames = Object.keys(defaultsByLevelName);
    return create(Object.fromEntries(levelNames.map((levelName) => [levelName, areExpanded])));
  }
  return {
    defaultsByLevelName,
    defaultsByPath: defaultsByPath.set(path, areExpanded),
    exceptionsByPath: exceptionsByPath.delete(path),
  };
}

// ============================================================================
// Internal
// ============================================================================

/** Returns `true` when the rows in `path`, or in every level when `path` is `null`, are `areExpanded` by default and none was set otherwise. */
function isEveryRowSetTo(expansion: Expansion, path: LevelPath | null, areExpanded: boolean): boolean {
  const { defaultsByLevelName, defaultsByPath, exceptionsByPath } = expansion;
  if (path !== null) return isExpandedByDefaultAt(expansion, path) === areExpanded && !exceptionsByPath.has(path);
  const isDefaultOfEveryLevel = Object.values(defaultsByLevelName).every((each) => each === areExpanded);
  return isDefaultOfEveryLevel && defaultsByPath.size === 0 && exceptionsByPath.size === 0;
}

const NO_EXCEPTIONS: PersistentMap<RowId, true> = PersistentMap.empty();
