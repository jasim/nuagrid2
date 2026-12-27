// A column's filter: its filter type, the operators it offers, and where its
// values come from. Column presets set it on every column they build
// (`ColumnSchema.filter`); a hand-built column sets it itself. The header
// menu, the condition editor, the filter bar and the in-memory source read
// `column.filter`.

import {
  FILTER_TYPE_DEFAULT_OPERATOR,
  FILTER_TYPE_OPERATORS,
  type FilterOperator,
  type FilterType,
  type FilterValue,
} from "./model";

/** One option of a select column's filter. */
export type FilterSelectOption = {
  readonly value: FilterValue;
  readonly label: string;
};

export type ColumnFilter = {
  readonly type: FilterType;
  /** The operators the column offers, in menu order. A new condition
   *  starts with the type's default operator when the column offers it,
   *  else with the first (`defaultFilterOperatorOf`). */
  readonly operators: readonly FilterOperator[];
  /** The text a cell value reads as: what search matches, and how a filter
   *  chip writes a value. */
  readonly format: (value: unknown) => string;
  /** A select column's options. A lookup column's values come from its
   *  lookup (`lookupSourceOf` of the column preset). */
  readonly selectOptions?: readonly FilterSelectOption[];
  /** A lookup column's key type: whether its values are text or numbers.
   *  Only reading a value from text needs it; nothing
   *  at runtime says which, so the column states it. */
  readonly lookupKeyType?: LookupKeyType;
};

/** Whether a lookup column's values are text or numbers. */
export type LookupKeyType = "text" | "number";

/** A column as the filter reads it. `ColumnSchema` is one. */
export type FilterableColumn = {
  readonly id: string;
  readonly name: string;
  readonly filter?: ColumnFilter;
};

/** The operator a new condition on the column starts with. */
export function defaultFilterOperatorOf(filter: Pick<ColumnFilter, "type" | "operators">): FilterOperator {
  const typeDefault = FILTER_TYPE_DEFAULT_OPERATOR[filter.type];
  return filter.operators.includes(typeDefault) ? typeDefault : filter.operators[0]!;
}

/**
 * Builds a column's filter from its type, with the type's operators unless
 * `operators` narrows them. Throws on an operator the type does not offer, and on
 * an empty `operators`.
 */
export function createColumnFilter(options: {
  readonly type: FilterType;
  readonly operators?: readonly FilterOperator[];
  readonly format: (value: unknown) => string;
  readonly selectOptions?: readonly FilterSelectOption[];
  readonly lookupKeyType?: LookupKeyType;
  /** Names the column in error messages. */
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
