// Which rows show their detail levels, as one fact: what a row does by default,
// and the rows that do the opposite.
//
// A row that arrives later, or comes back after leaving the data, needs no
// bookkeeping: the same fact already answers for it.

import type { RowKey } from "./identity";
import type { LevelPath } from "./level-path";
import { createEntityRowId, rowKey, type RowId } from "./row-id";
import { PMap } from "./pmap";

// ============================================================================
// Types
// ============================================================================

export type DetailsExpansion = {
  readonly defaultDetailsExpanded: "all" | "none" | ReadonlySet<RowKey>;
  /**
   * The rows that differ from the default, including rows the current data
   * lacks, by level, so that a level asks only of its own. There are only as
   * many as were toggled one at a time.
   */
  readonly exceptionsByPath: PMap<LevelPath, PMap<RowId, true>>;
};

/** Which rows are expanded until someone says otherwise: every row, none, or the rows with these keys on any level. */
export type DetailsDefaultExpanded = "all" | "none" | readonly RowKey[];

// ============================================================================
// Constructors
// ============================================================================

/** The expansion in which every row does what `defaultDetailsExpanded` says. */
export function create(defaultDetailsExpanded: DetailsDefaultExpanded): DetailsExpansion {
  return {
    defaultDetailsExpanded: typeof defaultDetailsExpanded === "string" ? defaultDetailsExpanded : new Set(defaultDetailsExpanded),
    exceptionsByPath: PMap.empty(),
  };
}

// ============================================================================
// Reads
// ============================================================================

/** Whether a row of the level at `path` shows its detail levels. */
export function isDetailsExpanded(expansion: DetailsExpansion, path: LevelPath, rowId: RowId): boolean {
  return isDetailsExpandedByDefault(expansion, rowId) !== (expansion.exceptionsByPath.get(path) ?? NO_EXCEPTIONS).has(rowId);
}

/**
 * Rows of the level at `path` among which are all that are expanded, whether or
 * not the data has them; or "all" when it costs less to ask each of its
 * `rowCount` rows.
 */
export function candidates(
  { defaultDetailsExpanded, exceptionsByPath }: DetailsExpansion,
  path: LevelPath,
  rowCount: number,
): readonly RowId[] | "all" {
  if (defaultDetailsExpanded === "all") return "all";
  const keys = defaultDetailsExpanded === "none" ? NO_KEYS : defaultDetailsExpanded;
  const exceptions = exceptionsByPath.get(path) ?? NO_EXCEPTIONS;
  if (keys.size + exceptions.size > rowCount) return "all";

  const rowIds: RowId[] = [];
  for (const key of keys) if (key !== "") rowIds.push(createEntityRowId(path, key));
  exceptions.forEach((_true, rowId) => {
    if (!keys.has(rowKey(rowId))) rowIds.push(rowId);
  });
  return rowIds;
}

// ============================================================================
// Updates
// ============================================================================

/** `expansion` with a row of the level at `path` showing its detail levels, or not. */
export function withDetailsExpanded(
  expansion: DetailsExpansion,
  path: LevelPath,
  rowId: RowId,
  expanded: boolean,
): DetailsExpansion {
  const { exceptionsByPath } = expansion;
  const before = exceptionsByPath.get(path) ?? NO_EXCEPTIONS;
  const isDefault = expanded === isDetailsExpandedByDefault(expansion, rowId);
  const exceptions = isDefault ? before.delete(rowId) : before.set(rowId, true);
  return {
    ...expansion,
    exceptionsByPath: exceptions.size === 0 ? exceptionsByPath.delete(path) : exceptionsByPath.set(path, exceptions),
  };
}

// ============================================================================
// Internal
// ============================================================================

const NO_EXCEPTIONS: PMap<RowId, true> = PMap.empty();
const NO_KEYS: ReadonlySet<RowKey> = new Set();

function isDetailsExpandedByDefault({ defaultDetailsExpanded }: DetailsExpansion, rowId: RowId): boolean {
  if (typeof defaultDetailsExpanded === "string") return defaultDetailsExpanded === "all";
  return defaultDetailsExpanded.has(rowKey(rowId));
}
