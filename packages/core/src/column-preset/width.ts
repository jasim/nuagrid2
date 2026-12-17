import type { ColumnSchema } from "../react/schema";
import type { ColId } from "../core/shared";
import {
  templateColumnsWithOverrides,
  DEFAULT_COLUMN_RESIZE_MIN_PX,
  trackForColumnWidth,
  type ColumnSizingOverrides,
} from "./column-sizing";
import { columnPresetOf } from "./preset";
import type { ColumnWidthMinimums } from "./types";

export function trackForColumn(
  column: ColumnSchema,
  overrides?: Readonly<Record<ColId, number>>,
  minWidths?: ColumnWidthMinimums,
  fillFloorPx?: number,
): string {
  const override = overrides?.[column.id];
  return override === undefined
    ? trackForColumnWidth(columnPresetOf(column)?.layout.width, minWidths, fillFloorPx)
    : `${override}px`;
}

export function templateColumns(
  columns: readonly ColumnSchema[],
  overrides?: ColumnSizingOverrides,
  minWidths?: ColumnWidthMinimums,
  fillFloors?: Readonly<Record<ColId, number>>,
): string {
  return overrides
    ? templateColumnsWithOverrides(
        columns,
        overrides,
        DEFAULT_COLUMN_RESIZE_MIN_PX,
        minWidths,
        fillFloors,
      )
    : columns
        .map((column) =>
          trackForColumn(column, undefined, minWidths, fillFloors?.[column.id]),
        )
        .join(" ");
}
