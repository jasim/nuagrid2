import type { ColId } from "../core/shared";
import type { ColumnSchema } from "../react/schema";
import { clampDraggedWidth, columnWidthBounds, type ColumnWidthBounds, type ColumnWidths } from "./column-sizing";
import { columnWidthOf } from "./preset";
import type { ColumnWidthMinimums } from "./types";

/** How narrow and how wide the columns of a level can be together, in pixels. */
export type LevelWidthLimits = {
  readonly minimumWidth: number;
  /** `"none"` when a column fills the space left. */
  readonly maximumWidth: number | "none";
};

/**
 * The column that stays in view while the others scroll sideways: the one that names the row
 * (`cardPlace: "title"`).
 */
export type FrozenColumn = {
  readonly colId: ColId;
  /** How much of the view it covers, in pixels: its smallest width, which every column has in a level that is wider than its box. */
  readonly width: number;
};

/**
 * The widest that a frozen column may be. A double press on a column's edge makes it as wide as the
 * longest name, and if it stayed then, no other column could come into view.
 */
const WIDEST_FROZEN_COLUMN = 420;

/** The CSS grid track of one column. */
export function trackForColumn(
  column: ColumnSchema,
  draggedWidths?: ColumnWidths,
  minimumWidths?: ColumnWidthMinimums,
): string {
  const { minimum, maximum } = boundsForColumn(column, draggedWidths, minimumWidths);
  return minimum === maximum ? `${minimum}px` : `minmax(${minimum}px, ${maximum === "1fr" ? maximum : `${maximum}px`})`;
}

/** The `grid-template-columns` of every row of a level. */
export function templateColumns(
  columns: readonly ColumnSchema[],
  draggedWidths?: ColumnWidths,
  minimumWidths?: ColumnWidthMinimums,
): string {
  return columns.map((column) => trackForColumn(column, draggedWidths, minimumWidths)).join(" ");
}

/**
 * The limits of the boxes that hold a level's rows. With them a row is exactly
 * as wide as the tracks of `templateColumns`, however wide the grid is.
 */
export function levelWidthLimits(
  columns: readonly ColumnSchema[],
  draggedWidths?: ColumnWidths,
  minimumWidths?: ColumnWidthMinimums,
): LevelWidthLimits {
  let minimumWidth = 0;
  let maximumWidth: LevelWidthLimits["maximumWidth"] = 0;
  for (const column of columns) {
    const { minimum, maximum } = boundsForColumn(column, draggedWidths, minimumWidths);
    minimumWidth += minimum;
    maximumWidth = maximumWidth === "none" || maximum === "1fr" ? "none" : maximumWidth + maximum;
  }
  return { minimumWidth, maximumWidth };
}

/** The column of a level that is frozen, or null where none names the row or the one that does is too wide. */
export function frozenColumnOf(columns: readonly ColumnSchema[], draggedWidths?: ColumnWidths): FrozenColumn | null {
  const title = columns.find(({ cardPlace }) => cardPlace === "title");
  if (!title) return null;
  const width = boundsForColumn(title, draggedWidths, undefined).minimum;
  return width <= WIDEST_FROZEN_COLUMN ? { colId: title.id, width } : null;
}

/** The one resolution of a column's width: what the user dragged it to, or else its preset's width. */
function boundsForColumn(
  column: ColumnSchema,
  draggedWidths: ColumnWidths | undefined,
  minimumWidths: ColumnWidthMinimums | undefined,
): ColumnWidthBounds {
  const dragged = draggedWidths?.[column.id];
  if (dragged === undefined) return columnWidthBounds(columnWidthOf(column), minimumWidths);
  const width = clampDraggedWidth(dragged);
  return { minimum: width, maximum: width };
}
