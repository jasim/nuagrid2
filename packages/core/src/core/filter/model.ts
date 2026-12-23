// The grid's one filter type, `LevelFilter`, and the vocabulary around it:
// operators, filter types, the operators each type offers, and value
// equality.
//
// No React and no DOM (`package-boundaries.test.ts`): a server imports these
// types and the URL codec (`./codec`) to read the filters a grid writes.
//
// What a filter selects is up to the data source. The in-memory source
// applies the rules in `./evaluate`; a server applies its own.

import { Temporal } from "@js-temporal/polyfill";

/**
 * Every operator, by how it takes its value: one value, a list of values, or
 * none. They are spelled as a filter's URL has them, in lowercase, and not in
 * camelCase as other literals of the core are.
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

/** How an operator takes its value. */
export function operatorShapeOf(operator: FilterOperator): FilterOperatorShape {
  return OPERATOR_SHAPES[operator];
}

/** Whether `value` names an operator. */
export function isFilterOperator(value: string): value is FilterOperator {
  return Object.prototype.hasOwnProperty.call(OPERATOR_SHAPES, value);
}

/**
 * A value a condition compares with: text, a number, a boolean, a calendar
 * date or an instant. A lookup column's value is a string or a number.
 */
export type FilterValue = string | number | boolean | Temporal.PlainDate | Temporal.Instant;

/** One condition on one column, keyed by the grid's column id (`ColId`). */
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
 * A level's filter: every condition must hold (several conditions on one
 * column too), and every word of `search` must appear in some column.
 */
export type LevelFilter = {
  readonly conditions: readonly FilterCondition[];
  readonly search: string | null;
};

export const EMPTY_LEVEL_FILTER: LevelFilter = { conditions: [], search: null };

/** The search text, or `null` when it has no words. */
export function normalizedSearch(search: string | null | undefined): string | null {
  if (search == null) return null;
  return search.trim() === "" ? null : search;
}

// ------------------------------------------------------------ filter types

/** What a column's filter compares: it picks the operators and inputs. */
export type FilterType = "text" | "number" | "date" | "timestamp" | "boolean" | "select" | "lookup";

/**
 * The operators each filter type offers, in menu order. A new condition
 * starts with the type's default (`FILTER_TYPE_DEFAULT_OPERATOR`).
 */
export const FILTER_TYPE_OPERATORS: Readonly<Record<FilterType, readonly FilterOperator[]>> = {
  text: ["contains", "eq", "neq", "startswith", "endswith", "in", "nin", "isnull", "isnotnull"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "in", "nin", "isnull", "isnotnull"],
  date: ["eq", "neq", "gt", "gte", "lt", "lte", "isnull", "isnotnull"],
  // "On" and "not on" name a whole day, which is a range of instants.
  timestamp: ["gt", "gte", "lt", "lte", "isnull", "isnotnull"],
  boolean: ["eq", "isnull", "isnotnull"],
  select: ["in", "nin", "isnull", "isnotnull"],
  lookup: ["in", "nin", "isnull", "isnotnull"],
};

/** The operator a new condition starts with, for each filter type. */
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

/** Equality of two filter values: temporal values by their canonical text;
 *  a number and its text are different values. */
export function filterValueEquals(a: FilterValue, b: FilterValue): boolean {
  if (a instanceof Temporal.PlainDate || a instanceof Temporal.Instant) {
    return (
      (b instanceof Temporal.PlainDate || b instanceof Temporal.Instant) &&
      a.constructor === b.constructor &&
      a.toString() === b.toString()
    );
  }
  return typeof a === typeof b && a === b;
}

/** The canonical text of a filter value: what the URL codec writes. */
export function serializeFilterValue(value: FilterValue): string {
  return value instanceof Temporal.PlainDate || value instanceof Temporal.Instant ? value.toString() : String(value);
}
