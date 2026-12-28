// Per-column filter configuration (`ColumnFilter`) attached to `ColumnSchema.filter`.
// Column presets construct this via `createColumnFilter`, and hand-built
// columns can supply it directly for filter UI components and data sources.

import {
  FILTER_TYPE_DEFAULT_OPERATOR,
  FILTER_TYPE_OPERATORS,
  type FilterOperator,
  type FilterType,
  type FilterValue,
} from "./model";

/** Single selectable option for a `"select"` column filter. */
export type FilterSelectOption = {
  readonly value: FilterValue;
  readonly label: string;
};

/** Filter metadata attached to a column schema. */
export type ColumnFilter = {
  readonly type: FilterType;
  /** Allowed operators for this column in display order (always non-empty). */
  readonly operators: readonly FilterOperator[];
  /** Formats a cell value as the text the cell shows. A search and the conditions of a `"text"` column compare this text, and filter chips show it. */
  readonly format: (value: unknown) => string;
  /** Static options for a `"select"` column (a `"lookup"` column loads options from its lookup source instead). */
  readonly selectOptions?: readonly FilterSelectOption[];
  /** Key type (`"text"` or `"number"`) for a `"lookup"` column, needed when parsing serialized filter values because runtime metadata does not distinguish them. */
  readonly lookupKeyType?: LookupKeyType;
};

/** Key type of a `"lookup"` column's filter values. */
export type LookupKeyType = "text" | "number";

/** Minimal column shape read by filter helpers (`ColumnSchema` satisfies this type). */
export type FilterableColumn = {
  readonly id: string;
  readonly name: string;
  readonly filter?: ColumnFilter;
};

/** Returns `FILTER_TYPE_DEFAULT_OPERATOR[filter.type]` if offered by `filter.operators`, or falls back to `filter.operators[0]`. */
export function defaultFilterOperatorOf(filter: Pick<ColumnFilter, "type" | "operators">): FilterOperator {
  const typeDefault = FILTER_TYPE_DEFAULT_OPERATOR[filter.type];
  return filter.operators.includes(typeDefault) ? typeDefault : filter.operators[0]!;
}

/**
 * Builds a validated `ColumnFilter` for `options.type`, defaulting `operators`
 * to `FILTER_TYPE_OPERATORS[options.type]`. Throws if `operators` is empty or
 * contains any operator not supported by `options.type`.
 */
export function createColumnFilter(options: {
  readonly type: FilterType;
  readonly operators?: readonly FilterOperator[];
  readonly format: (value: unknown) => string;
  readonly selectOptions?: readonly FilterSelectOption[];
  readonly lookupKeyType?: LookupKeyType;
  /** Column name included in validation error messages (defaults to `"column"`). */
  readonly label?: string;
}): ColumnFilter {
  const typeOperators = FILTER_TYPE_OPERATORS[options.type];
  const label = options.label ?? "column";
  const operators = options.operators ?? typeOperators;
  for (const operator of operators) {
    if (!typeOperators.includes(operator)) {
      throw new Error(`${label}: filter operator "${operator}" is not offered by the ${options.type} filter type`);
    }
  }
  if (operators.length === 0) {
    throw new Error(`${label}: a filter needs at least one operator`);
  }
  return {
    type: options.type,
    operators,
    format: options.format,
    ...(options.selectOptions ? { selectOptions: options.selectOptions } : {}),
    ...(options.lookupKeyType ? { lookupKeyType: options.lookupKeyType } : {}),
  };
}
