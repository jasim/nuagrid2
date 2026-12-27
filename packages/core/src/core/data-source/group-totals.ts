// The totals a group's heading shows: one value for each column with an `aggregate`.

import { isEmptyCellValue, type ColId, type ColumnAggregate, type RowNode } from "../shared";
import type { GroupColumn } from "./lay-out";

/** The total of each of `columns` that has an `aggregate`, over `nodes`. */
export function totalsOf(nodes: readonly RowNode[], columns: readonly GroupColumn[]): RowNode["values"] {
  const totals: Record<ColId, unknown> = {};
  for (const column of columns) {
    if (column.aggregate === undefined) continue;
    const values = nodes.map((node) => node.values[column.id]);
    totals[column.id] = totalOf(values, column.aggregate, column);
  }
  return totals;
}

function totalOf(values: readonly unknown[], aggregate: ColumnAggregate, { id, compare }: GroupColumn): unknown {
  if (typeof aggregate === "function") return aggregate(values);
  const present = values.filter((value) => !isEmptyCellValue(value));
  if (aggregate === "count") return present.length;

  if (aggregate === "sum" || aggregate === "average") {
    const numbers = present.map(Number).filter(Number.isFinite);
    if (numbers.length === 0) return null;
    const sum = numbers.reduce((total, number) => total + number, 0);
    return aggregate === "sum" ? sum : sum / numbers.length;
  }

  if (!compare) throw new Error(`Column "${id}": "${aggregate}" needs the column to have a \`compare\`.`);
  if (present.length === 0) return null;
  if (aggregate === "min") return present.reduce((least, value) => (compare(value, least) < 0 ? value : least));
  return present.reduce((greatest, value) => (compare(value, greatest) > 0 ? value : greatest));
}
