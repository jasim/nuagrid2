// What a level asks its data source for: a `Query`, which holds the sort, the
// filter and the app's own fields, and a page of the list that the query gives.
//
// The grid sorts and filters nothing itself. Of a query it reads only `sort`, for
// the arrow and the rank in a header and the next press on it. Only the data source
// knows what a sort or a filter means.

import type { LevelFilter } from "../filter";
import type { ColId } from "./identity";

// ============================================================================
// Types
// ============================================================================

/**
 * Conditions a level's rows are fetched by. The app chooses every value.
 *
 * `sort` and `filter` have fixed names because separate parts must agree on
 * them: a column header writes `sort`, the app's search field writes `filter`,
 * and the in-memory data source reads both. Every other field is the app's own,
 * such as a grouping, a region or a page size.
 *
 * A query must be data that `JSON.stringify` can write, because `queryEquals`
 * compares that text. A `Temporal` value qualifies. A `Map`, a `Set` or a
 * function does not: two that differ would count as equal.
 */
export type Query = {
  /** Sort columns, the most significant first. */
  readonly sort?: readonly SortDescriptor[];
  readonly filter?: LevelFilter;
  readonly [field: string]: unknown;
};

/** One column of a sort, and the direction it is sorted in. */
export type SortDescriptor = { readonly colId: ColId; readonly direction: "ascending" | "descending" };

/** Page a level asks for. `number` counts from 1. */
export type PageRequest = { readonly number: number };

/** Page a data source answered with. An answer that holds every row of the list has none. */
export type PageAnswer = {
  /** Number of the page, counted from 1. */
  readonly number: number;
  /** Required, because the grid would otherwise have to guess whether a next page exists. */
  readonly isLast: boolean;
  /** Number of pages in the list. Omitted by a data source that cannot count them cheaply. */
  readonly pageCount?: number;
};

// ============================================================================
// Reads
// ============================================================================

/**
 * Returns `true` when `JSON.stringify` writes the same text for `a` and `b`.
 *
 * An absent field equals an `undefined` one, and two `Temporal` values of the
 * same date or time are equal. The order of the fields counts: a query with the
 * same fields in another order is a different one, which costs one more fetch.
 */
export function queryEquals(a: Query, b: Query): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Returns `query` with the sort that the next press on the header of `colId`
 * asks for: ascending, then descending, then not by this column.
 *
 * With `"dropped"`, as after a plain press, the query no longer sorts by any other
 * column. With `"kept"`, as after a press with Shift, it still sorts by the others
 * in the same order: this column is added after them, and keeps its place when it
 * turns descending. Every other field of the query is kept.
 */
export function toggleSortInQuery(query: Query, colId: ColId, otherColumns: "dropped" | "kept" = "dropped"): Query {
  const isByThisColumn = (descriptor: SortDescriptor) => descriptor.colId === colId;

  let sort = query.sort ?? [];
  if (otherColumns === "dropped") sort = sort.filter(isByThisColumn);

  const direction = sort.find(isByThisColumn)?.direction;
  if (direction === undefined) {
    sort = [...sort, { colId, direction: "ascending" }];
  } else if (direction === "ascending") {
    sort = sort.map((descriptor) => (isByThisColumn(descriptor) ? { colId, direction: "descending" } : descriptor));
  } else {
    sort = sort.filter((descriptor) => !isByThisColumn(descriptor));
  }

  // `queryEquals` takes an `undefined` sort as equal to a missing one, but not an
  // empty list. So a query with no column left to sort by equals one that never had a sort.
  return { ...query, sort: sort.length > 0 ? sort : undefined };
}
