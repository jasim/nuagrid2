// Filter data model (`LevelFilter`, `FilterCondition`, `FilterOperator`,
// `FilterType`, `FilterValue`) and pure value helpers.
//
// This module has no React or DOM dependencies (enforced by
// `package-boundaries.test.ts`), so both client code and Node servers can
// import these types directly. The data source evaluates a `LevelFilter` against
// its rows: a server by its own rules, and an in-memory source with
// `createFilterPredicate` (`evaluate.ts`).

import { Temporal } from "../values";

/**
 * Maps every `FilterOperator` to its arity (`"scalar"`, `"list"`, or `"none"`).
 * Operator names are lowercase (rather than camelCase) to match URL query syntax.
 */
export const OPERATOR_SHAPES = {
  eq: "scalar",
  neq: "scalar",
  gt: "scalar",
  gte: "scalar",
  lt: "scalar",
  lte: "scalar",
  contains: "scalar",
  startswith: "scalar",
  endswith: "scalar",
  in: "list",
  nin: "list",
  isnull: "none",
  isnotnull: "none",
} as const;

export type FilterOperatorShape = "scalar" | "list" | "none";
export type FilterOperator = keyof typeof OPERATOR_SHAPES;
type OperatorsOfShape<Shape extends FilterOperatorShape> = {
  [Operator in FilterOperator]: (typeof OPERATOR_SHAPES)[Operator] extends Shape ? Operator : never;
}[FilterOperator];
export type ScalarFilterOperator = OperatorsOfShape<"scalar">;
export type ListFilterOperator = OperatorsOfShape<"list">;
export type NullFilterOperator = OperatorsOfShape<"none">;

/** Returns whether `operator` takes a `"scalar"` value, a `"list"` of values, or `"none"`. */
export function operatorShapeOf(operator: FilterOperator): FilterOperatorShape {
  return OPERATOR_SHAPES[operator];
}

/** Type guard returning `true` when `value` is a recognized `FilterOperator`. */
export function isFilterOperator(value: string): value is FilterOperator {
  return Object.prototype.hasOwnProperty.call(OPERATOR_SHAPES, value);
}

/** Value compared by a `FilterCondition`: string, number, boolean, `Temporal.PlainDate`, or `Temporal.Instant` (lookup columns use string or number keys). A host makes the last two with the `Temporal` that the package exports, because a filter does not know those of another copy. */
export type FilterValue = string | number | boolean | Temporal.PlainDate | Temporal.Instant;

/** Single column predicate keyed by `colId`, discriminated by operator shape. */
export type FilterCondition =
  | {
      readonly colId: string;
      readonly operator: ScalarFilterOperator;
      readonly value: FilterValue;
    }
  | {
      readonly colId: string;
      readonly operator: ListFilterOperator;
      readonly values: readonly FilterValue[];
    }
  | {
      readonly colId: string;
      readonly operator: NullFilterOperator;
    };

/**
 * Complete filter for a level: all `conditions` are AND-ed together (including
 * multiple conditions on the same column), and every word in `search` must
 * match at least one column that has a filter.
 */
export type LevelFilter = {
  readonly conditions: readonly FilterCondition[];
  readonly search: string | null;
};

/** Shared empty `LevelFilter` with no conditions and no search text. */
export const EMPTY_LEVEL_FILTER: LevelFilter = { conditions: [], search: null };

/** Returns `null` when `search` is nullish or whitespace-only, or returns `search` unchanged otherwise. */
export function normalizeSearch(search: string | null | undefined): string | null {
  if (search == null) return null;
  return search.trim() === "" ? null : search;
}

// ------------------------------------------------------------ filter types

/** Category of values compared by a column filter, determining allowed operators and editor UI. */
export type FilterType = "text" | "number" | "date" | "timestamp" | "boolean" | "select" | "lookup";

/** Allowed operators for each `FilterType`, in display order. */
export const FILTER_TYPE_OPERATORS: Readonly<Record<FilterType, readonly FilterOperator[]>> = {
  text: ["contains", "eq", "neq", "startswith", "endswith", "in", "nin", "isnull", "isnotnull"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "in", "nin", "isnull", "isnotnull"],
  date: ["eq", "neq", "gt", "gte", "lt", "lte", "isnull", "isnotnull"],
  // Timestamps omit `eq`/`neq` because matching a whole calendar day requires a range of instants.
  timestamp: ["gt", "gte", "lt", "lte", "isnull", "isnotnull"],
  boolean: ["eq", "isnull", "isnotnull"],
  select: ["in", "nin", "isnull", "isnotnull"],
  lookup: ["in", "nin", "isnull", "isnotnull"],
};

/** Default operator chosen when adding a new condition for each `FilterType`. */
export const FILTER_TYPE_DEFAULT_OPERATOR: Readonly<Record<FilterType, FilterOperator>> = {
  text: "contains",
  number: "eq",
  date: "gte",
  timestamp: "gte",
  boolean: "eq",
  select: "in",
  lookup: "in",
};

// ------------------------------------------------------------- values

/** Compares a `FilterValue` with another one, or with a cell's value, for strict equality (`Temporal.PlainDate` and `Temporal.Instant` compare by type and ISO string, while numbers and numeric strings are unequal). */
export function filterValueEquals(a: FilterValue, b: unknown): boolean {
  if (a instanceof Temporal.PlainDate || a instanceof Temporal.Instant) {
    return (
      (b instanceof Temporal.PlainDate || b instanceof Temporal.Instant) &&
      a.constructor === b.constructor &&
      a.toString() === b.toString()
    );
  }
  return typeof a === typeof b && a === b;
}

/** Converts a `FilterValue` to its canonical string representation (ISO string for Temporal values, `String(value)` for primitives). */
export function serializeFilterValue(value: FilterValue): string {
  return value instanceof Temporal.PlainDate || value instanceof Temporal.Instant ? value.toString() : String(value);
}
