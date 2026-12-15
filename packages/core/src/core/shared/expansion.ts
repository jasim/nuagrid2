// Which rows show their detail levels, as one fact: what a row does by default,
// and the rows that do the opposite.
//
// A row that arrives later, or comes back after leaving the data, needs no
// bookkeeping: the same fact already answers for it.

import { rowKey, type RowId, type RowKey } from "./identity";

/** Which rows are expanded until someone says otherwise: every row, none, or the rows with these keys on any level. */
export type DefaultExpanded = "all" | "none" | readonly RowKey[];

export type DetailsExpansion = {
  readonly defaultExpanded: "all" | "none" | ReadonlySet<RowKey>;
  /** The rows that differ from the default, including rows the current data lacks. */
  readonly exceptions: ReadonlySet<RowId>;
};

export function detailsExpansion(defaultExpanded: DefaultExpanded): DetailsExpansion {
  return {
    defaultExpanded: typeof defaultExpanded === "string" ? defaultExpanded : new Set(defaultExpanded),
    exceptions: new Set(),
  };
}

export function isExpanded(expansion: DetailsExpansion, rowId: RowId): boolean {
  return expandsByDefault(expansion, rowId) !== expansion.exceptions.has(rowId);
}

export function withExpanded(expansion: DetailsExpansion, rowId: RowId, expanded: boolean): DetailsExpansion {
  const exceptions = new Set(expansion.exceptions);
  if (expanded === expandsByDefault(expansion, rowId)) exceptions.delete(rowId);
  else exceptions.add(rowId);
  return { ...expansion, exceptions };
}

function expandsByDefault({ defaultExpanded }: DetailsExpansion, rowId: RowId): boolean {
  if (typeof defaultExpanded === "string") return defaultExpanded === "all";
  return defaultExpanded.has(rowKey(rowId));
}
