// Some rows of a level, or all of them. Who names some rows names them by
// whatever it knows them by: a host by `RowKey`, the grid by `RowId`, a node
// table by position. "all" stands for every row of the level, without naming
// one, whether they are many or their names are not known: each module that
// takes one knows what every row of a level is for it, so it alone reads "all".
// This module only carries the names over from one kind of name to another.

// ============================================================================
// Types
// ============================================================================

/** Some rows of one level, each by `Name`, or "all" of its rows. The level is said beside it. */
export type SomeRows<Name> = readonly Name[] | "all";

// ============================================================================
// Reads
// ============================================================================

/** The same rows, each named by `rename` of its name; "all" stays "all". */
export function map<Name, Renamed>(someRows: SomeRows<Name>, rename: (name: Name) => Renamed): SomeRows<Renamed> {
  return someRows === "all" ? "all" : someRows.map((name) => rename(name));
}
