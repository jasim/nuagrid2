// Evaluates a `LevelFilter` against a row's values, for a data source that holds
// its rows in memory. A server applies rules of its own to the same filter.
//
// - Text ignores case and reads what the cell shows (`ColumnFilter.format`).
//   `eq`, `neq`, `in` and `nin` compare the whole text.
// - A number cell may hold numeric text, a date cell a `Temporal.PlainDate` or
//   `YYYY-MM-DD` text, and a timestamp cell a `Temporal.Instant` or ISO text. A
//   cell that holds anything else equals no value and is not before or after one.
// - Boolean, select and lookup cells compare with `filterValueEquals`, so `1`
//   and `"1"` differ.
// - An empty cell matches `isnull`, `neq` and `nin`, and no other operator.
// - A search is split at spaces. Each word must be in the text of some column
//   that has a filter.

import { Temporal } from "@js-temporal/polyfill";
import { finiteNumericValue, parsePlainDate } from "../values";
import type { ColumnFilter, FilterableColumn } from "./column";
import {
  filterValueEquals,
  serializeFilterValue,
  type FilterCondition,
  type FilterOperator,
  type FilterValue,
  type LevelFilter,
} from "./model";

type CellTest = (cell: unknown) => boolean;

/**
 * Returns a predicate that tells whether a row with the given `values` matches
 * `filter`: every condition holds and every word of the search is found. A
 * filter with no condition and no search matches every row.
 *
 * Throws an error that names the column when a condition is on a column that is
 * not in `columns` or has no filter, uses an operator the column does not
 * offer, or holds a value of another type than the column's.
 */
export function createFilterPredicate(
  filter: LevelFilter,
  columns: readonly Pick<FilterableColumn, "id" | "filter">[],
): (values: Readonly<Record<string, unknown>>) => boolean {
  const conditions = filter.conditions.map((condition) => {
    const columnFilter = columns.find(({ id }) => id === condition.colId)?.filter;
    if (!columnFilter) {
      throw new Error(
        `Column "${condition.colId}": a filter condition is on it, but no column of that id has a filter.`,
      );
    }
    return { colId: condition.colId, isMetBy: createConditionTest(condition, columnFilter) };
  });
  const words = (filter.search ?? "")
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => word.toLocaleLowerCase());
  const searchedColumns = columns.flatMap(({ id, filter }) => (filter ? [{ id, format: filter.format }] : []));

  return (values) =>
    conditions.every(({ colId, isMetBy }) => isMetBy(values[colId])) &&
    words.every((word) =>
      searchedColumns.some(({ id, format }) => format(values[id]).toLocaleLowerCase().includes(word)),
    );
}

/** Creates the test of one condition, which adds to `createValueTest` what the condition's operator makes of an empty cell. */
function createConditionTest(condition: FilterCondition, filter: ColumnFilter): CellTest {
  const { colId, operator } = condition;
  if (!filter.operators.includes(operator)) {
    throw new Error(`Column "${colId}": its filter does not offer the operator "${operator}".`);
  }
  // Only a text column takes "" as empty, because "" can be the value of a select option.
  const isEmpty: CellTest = (cell) => cell === null || cell === undefined || (filter.type === "text" && cell === "");
  switch (condition.operator) {
    case "isnull":
      return isEmpty;
    case "isnotnull":
      return (cell) => !isEmpty(cell);
    case "neq": {
      const isEqual = createValueTest(colId, filter, "eq", condition.value);
      return (cell) => isEmpty(cell) || !isEqual(cell);
    }
    case "in": {
      const equalityTests = condition.values.map((value) => createValueTest(colId, filter, "eq", value));
      return (cell) => !isEmpty(cell) && equalityTests.some((isEqual) => isEqual(cell));
    }
    case "nin": {
      const equalityTests = condition.values.map((value) => createValueTest(colId, filter, "eq", value));
      return (cell) => isEmpty(cell) || !equalityTests.some((isEqual) => isEqual(cell));
    }
    case "eq":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
    case "contains":
    case "startswith":
    case "endswith": {
      const isMatch = createValueTest(colId, filter, condition.operator, condition.value);
      return (cell) => !isEmpty(cell) && isMatch(cell);
    }
  }
}

/** Operators that compare the text of a cell with the text of a condition, both in lower case. */
const TEXT_COMPARISONS: Partial<Record<FilterOperator, (cellText: string, text: string) => boolean>> = {
  eq: (cellText, text) => cellText === text,
  contains: (cellText, text) => cellText.includes(text),
  startswith: (cellText, text) => cellText.startsWith(text),
  endswith: (cellText, text) => cellText.endsWith(text),
};

/** Operators that compare by order. `order` is negative when the cell comes before the condition's value, and `0` when they are equal. */
const ORDER_COMPARISONS: Partial<Record<FilterOperator, (order: number) => boolean>> = {
  eq: (order) => order === 0,
  gt: (order) => order > 0,
  gte: (order) => order >= 0,
  lt: (order) => order < 0,
  lte: (order) => order <= 0,
};

/** Creates the test that compares a cell, which is not empty, with `value`. Throws when `value` or `operator` does not suit the column's type. */
function createValueTest(colId: string, filter: ColumnFilter, operator: FilterOperator, value: FilterValue): CellTest {
  const { type, format } = filter;
  const compareText = TEXT_COMPARISONS[operator];
  const compareOrder = ORDER_COMPARISONS[operator];
  if (type === "text" && typeof value === "string" && compareText) {
    const text = value.toLocaleLowerCase();
    return (cell) => compareText(format(cell).toLocaleLowerCase(), text);
  }
  if (type === "number" && typeof value === "number" && Number.isFinite(value) && compareOrder) {
    return (cell) => {
      const number = finiteNumericValue(cell);
      return number !== null && compareOrder(number - value);
    };
  }
  if (type === "date" && value instanceof Temporal.PlainDate && compareOrder) {
    return (cell) => {
      const date = parseDateCell(cell);
      return date !== null && compareOrder(Temporal.PlainDate.compare(date, value));
    };
  }
  if (type === "timestamp" && value instanceof Temporal.Instant && compareOrder) {
    return (cell) => {
      const instant = parseTimestampCell(cell);
      return instant !== null && compareOrder(Temporal.Instant.compare(instant, value));
    };
  }
  // An option of a select column may have a value of any type.
  const isComparedAsStored =
    (type === "boolean" && typeof value === "boolean") ||
    (type === "lookup" && (typeof value === "string" || typeof value === "number")) ||
    type === "select";
  if (isComparedAsStored && operator === "eq") return (cell) => filterValueEquals(value, cell);
  throw new Error(
    `Column "${colId}": a ${type} filter cannot compare by "${operator}" with the ${typeof value} ${JSON.stringify(serializeFilterValue(value))}.`,
  );
}

function parseDateCell(cell: unknown): Temporal.PlainDate | null {
  if (cell instanceof Temporal.PlainDate) return cell;
  return typeof cell === "string" ? parsePlainDate(cell) : null;
}

function parseTimestampCell(cell: unknown): Temporal.Instant | null {
  if (cell instanceof Temporal.Instant) return cell;
  if (typeof cell !== "string") return null;
  try {
    return Temporal.Instant.from(cell);
  } catch {
    return null;
  }
}
