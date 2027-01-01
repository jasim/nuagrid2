import type { ColId } from "../core/shared";
import type { ColumnWidth, ColumnWidthMinimums, NamedColumnWidth } from "./types";

const NARROWEST_DRAGGED_WIDTH = 48;

/** The widths that a person gave columns of one level name by dragging their edges, in pixels. Any other column has the width of its schema. */
export type ColumnWidths = Readonly<Record<ColId, number>>;

/**
 * The narrowest and widest a column may be, in pixels; `"1fr"` is a share of
 * the space the other columns leave. Neither may depend on the text in the
 * cells: each row lays its cells out from its own copy of the level's tracks,
 * so a width taken from text would put the rows out of line with each other.
 */
export type ColumnWidthBounds = {
  readonly minimum: number;
  readonly maximum: number | "1fr";
};

/**
 * A width that a person dragged, as the column takes it. The bounds of the column's
 * schema do not limit it: they say how wide a column is that nobody has sized, and
 * a timestamp column would have 16px to be dragged in, which reads as an edge that does
 * not work. The one floor keeps a column from being dragged away to nothing.
 */
export function clampDraggedWidth(width: number): number {
  return Math.max(NARROWEST_DRAGGED_WIDTH, Math.round(width));
}

/** The bounds of each named width before an app's floors. */
const NAMED_WIDTH_BOUNDS: Record<NamedColumnWidth, ColumnWidthBounds> = {
  compact: { minimum: 72, maximum: 104 },
  fill: { minimum: 120, maximum: "1fr" },
  numeric: { minimum: 80, maximum: 112 },
  date: { minimum: 112, maximum: 128 },
  timestamp: { minimum: 144, maximum: 160 },
  select: { minimum: 96, maximum: 160 },
  foreignKey: { minimum: 144, maximum: 220 },
};

/**
 * The bounds of a preset width; a column without one fills. A `minimum` above its
 * `maximum` lifts the `maximum`, as CSS `minmax()` does, so that the sum of the `maximum`s
 * is what the tracks come to.
 */
export function columnWidthBounds(
  width: ColumnWidth | undefined,
  minimumWidths?: ColumnWidthMinimums,
): ColumnWidthBounds {
  if (typeof width !== "object") return namedWidthBounds(width ?? "fill", minimumWidths);
  const minimum = width.minimum ?? 0;
  return { minimum, maximum: liftedMaximum(width.maximum ?? width.ideal ?? "1fr", minimum) };
}

/** The bounds of a named width, after an app's floors. */
export function namedWidthBounds(width: NamedColumnWidth, minimumWidths?: ColumnWidthMinimums): ColumnWidthBounds {
  const bounds = NAMED_WIDTH_BOUNDS[width];
  const floor = minimumWidths?.[width];
  const minimum =
    floor === undefined || !Number.isFinite(floor) ? bounds.minimum : Math.max(bounds.minimum, Math.round(floor));
  return { minimum, maximum: liftedMaximum(bounds.maximum, minimum) };
}

function liftedMaximum(maximum: ColumnWidthBounds["maximum"], minimum: number): ColumnWidthBounds["maximum"] {
  return maximum === "1fr" ? maximum : Math.max(maximum, minimum);
}
