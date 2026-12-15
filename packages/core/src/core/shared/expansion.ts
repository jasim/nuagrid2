// Which rows show their detail levels, as one fact: what a row does by default,
// and the rows that do the opposite.
//
// A row that arrives later, or comes back after leaving the data, needs no
// bookkeeping: the same fact already answers for it.

import { rowKey, type RowId, type RowKey } from "./identity";
import { PMap } from "./pmap";

/** Which rows are expanded until someone says otherwise: every row, none, or the rows with these keys on any level. */
export type DefaultExpanded = "all" | "none" | readonly RowKey[];

export type DetailsExpansion = {
  readonly defaultExpanded: "all" | "none" | ReadonlySet<RowKey>;
  /**
   * The rows that differ from the default, including rows the current data
   * lacks. There are only as many as were toggled one at a time.
   */
  readonly exceptions: PMap<RowId, true>;
};

export function createDetailsExpansion(defaultExpanded: DefaultExpanded): DetailsExpansion {
  return {
    defaultExpanded: typeof defaultExpanded === "string" ? defaultExpanded : new Set(defaultExpanded),
    exceptions: PMap.empty(),
  };
}

export function isDetailsExpanded(expansion: DetailsExpansion, rowId: RowId): boolean {
  return isExpandedByDefault(expansion, rowId) !== expansion.exceptions.has(rowId);
}

export function withDetailsExpanded(expansion: DetailsExpansion, rowId: RowId, expanded: boolean): DetailsExpansion {
  const { exceptions } = expansion;
  const isDefault = expanded === isExpandedByDefault(expansion, rowId);
  return { ...expansion, exceptions: isDefault ? exceptions.delete(rowId) : exceptions.set(rowId, true) };
}

function isExpandedByDefault({ defaultExpanded }: DetailsExpansion, rowId: RowId): boolean {
  if (typeof defaultExpanded === "string") return defaultExpanded === "all";
  return defaultExpanded.has(rowKey(rowId));
}
