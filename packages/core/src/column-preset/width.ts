import type { ColumnSchema } from "../react/schema";
import type { ColId } from "../core/shared";
import {
  templateColumnsWithOverrides,
  DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH,
  trackForColumnWidth,
  type ColumnSizingOverrides,
} from "./column-sizing";
import { columnPresetOf } from "./preset";
import type { ColumnWidthMinimums } from "./types";

export function trackForColumn(
  column: ColumnSchema,
  overrides?: Readonly<Record<ColId, number>>,
  minimumWidths?: ColumnWidthMinimums,
  fillFloorPixels?: number,
): string {
  const override = overrides?.[column.id];
  return override === undefined
    ? trackForColumnWidth(columnPresetOf(column)?.layout.width, minimumWidths, fillFloorPixels)
    : `${override}px`;
}

export function templateColumns(
  columns: readonly ColumnSchema[],
  overrides?: ColumnSizingOverrides,
  minimumWidths?: ColumnWidthMinimums,
  fillFloors?: Readonly<Record<ColId, number>>,
): string {
  return overrides
    ? templateColumnsWithOverrides(columns, overrides, DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH, minimumWidths, fillFloors)
    : columns.map((column) => trackForColumn(column, undefined, minimumWidths, fillFloors?.[column.id])).join(" ");
}
