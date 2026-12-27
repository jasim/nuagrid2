// Parametric representation of a subset of rows within one level (`readonly
// Name[] | "all"`), used across modules with different row identifiers
// (`RowKey` from hosts, `RowId` in core state, numeric positions in `NodeTable`).
// Each consumer interprets `"all"` against its own row set.

// ============================================================================
// Types
// ============================================================================

/** Either specific row identifiers in a level, or `"all"` rows of that level. */
export type SomeRows<Name> = readonly Name[] | "all";

// ============================================================================
// Reads
// ============================================================================

/** Transforms each identifier in `someRows` with `rename`, preserving `"all"`. */
export function map<Name, Renamed>(someRows: SomeRows<Name>, rename: (name: Name) => Renamed): SomeRows<Renamed> {
  return someRows === "all" ? "all" : someRows.map((name) => rename(name));
}
