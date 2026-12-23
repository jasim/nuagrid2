import type { ColumnSchema } from "../react/schema";
import {
  clampColumnPixelWidth,
  columnWidthBounds,
  type ColumnSizingOverrides,
  type ColumnWidthBounds,
} from "./column-sizing";
import { columnWidthOf } from "./preset";
import type { ColumnWidthMinimums } from "./types";

/** How narrow and how wide the columns of a level can be together, in pixels. */
export type LevelWidthLimits = {
  readonly minimumWidth: number;
  /** `"none"` when a column fills the space left. */
  readonly maximumWidth: number | "none";
};

/** The CSS grid track of one column. */
export function trackForColumn(
  column: ColumnSchema,
  overrides?: Readonly<ColumnSizingOverrides>,
  minimumWidths?: ColumnWidthMinimums,
): string {
  const { min, max } = boundsForColumn(column, overrides, minimumWidths);
  return min === max ? `${min}px` : `minmax(${min}px, ${max === "1fr" ? max : `${max}px`})`;
}

/** The `grid-template-columns` of every row of a level. */
export function templateColumns(
  columns: readonly ColumnSchema[],
  overrides?: Readonly<ColumnSizingOverrides>,
  minimumWidths?: ColumnWidthMinimums,
): string {
  return columns.map((column) => trackForColumn(column, overrides, minimumWidths)).join(" ");
}

/**
 * The limits of the boxes that hold a level's rows. With them a row is exactly
 * as wide as the tracks of `templateColumns`, however wide the grid is.
 */
export function levelWidthLimits(
  columns: readonly ColumnSchema[],
  overrides?: Readonly<ColumnSizingOverrides>,
  minimumWidths?: ColumnWidthMinimums,
): LevelWidthLimits {
  let minimumWidth = 0;
  let maximumWidth: LevelWidthLimits["maximumWidth"] = 0;
  for (const column of columns) {
    const { min, max } = boundsForColumn(column, overrides, minimumWidths);
    minimumWidth += min;
    maximumWidth = maximumWidth === "none" || max === "1fr" ? "none" : maximumWidth + max;
  }
  return { minimumWidth, maximumWidth };
}

/** The one resolution of a column's width: what the user dragged it to, or else its preset's width. */
function boundsForColumn(
  column: ColumnSchema,
  overrides: Readonly<ColumnSizingOverrides> | undefined,
  minimumWidths: ColumnWidthMinimums | undefined,
): ColumnWidthBounds {
  const override = overrides?.[column.id];
  if (override === undefined) return columnWidthBounds(columnWidthOf(column), minimumWidths);
  const width = clampColumnPixelWidth(override);
  return { min: width, max: width };
}
