import type { ColumnSchema } from "../react/schema";
import type { ColId, LevelPath } from "../core/shared";
import type { ColumnWidth, ColumnWidthMinimums, NamedColumnWidth } from "./types";

export const DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH = 48;

export type ColumnSizingStorageKeyContext = {
  path: LevelPath;
  levelName: string;
  columns: readonly ColumnSchema[];
};

export type ColumnSizingStorageKey = string | ((context: ColumnSizingStorageKeyContext) => string | undefined);

export type ColumnSizingOptions = {
  storageKey?: ColumnSizingStorageKey;
  isEnabled?: boolean;
  /** The narrowest a column can be dragged to. */
  minimumPixelWidth?: number;
  /** Floors for the named default widths of columns nobody has sized. */
  minimumWidths?: ColumnWidthMinimums;
};

export type ResolvedColumnSizing = {
  isEnabled: boolean;
  storageKey?: string;
  minimumPixelWidth: number;
  minimumWidths: ColumnWidthMinimums;
};

export type ColumnSizingOverrides = Record<ColId, number>;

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

export function resolveColumnSizing(
  options: ColumnSizingOptions | undefined,
  context: ColumnSizingStorageKeyContext,
): ResolvedColumnSizing {
  const storageKey = resolveStorageKey(options?.storageKey, context);
  const minimumPixelWidth = normalizeMinimumPixelWidth(options?.minimumPixelWidth);
  return {
    isEnabled: options?.isEnabled ?? storageKey !== undefined,
    storageKey,
    minimumPixelWidth,
    minimumWidths: options?.minimumWidths ?? {},
  };
}

export function loadColumnSizingOverrides(
  sizing: ResolvedColumnSizing,
  columns: readonly ColumnSchema[],
): ColumnSizingOverrides {
  if (!sizing.isEnabled || !sizing.storageKey) return {};
  const raw = readLocalStorage(sizing.storageKey);
  if (raw === null) return {};
  try {
    return sanitizeColumnSizingOverrides(JSON.parse(raw) as unknown, columns, sizing.minimumPixelWidth);
  } catch {
    return {};
  }
}

export function saveColumnSizingOverrides(
  sizing: ResolvedColumnSizing,
  columns: readonly ColumnSchema[],
  overrides: ColumnSizingOverrides,
): void {
  if (!sizing.isEnabled || !sizing.storageKey) return;
  writeLocalStorage(
    sizing.storageKey,
    JSON.stringify(sanitizeColumnSizingOverrides(overrides, columns, sizing.minimumPixelWidth)),
  );
}

export function sanitizeColumnSizingOverrides(
  value: unknown,
  columns: readonly ColumnSchema[],
  minimumPixelWidth = DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH,
): ColumnSizingOverrides {
  const raw = parsePersistedWidths(value);
  if (!raw) return {};

  const knownColIds = new Set<ColId>(columns.map((column) => column.id));
  const sanitized: ColumnSizingOverrides = {};
  for (const [colId, width] of Object.entries(raw)) {
    if (!knownColIds.has(colId)) continue;
    if (typeof width !== "number" || !Number.isFinite(width)) continue;
    sanitized[colId] = clampColumnPixelWidth(width, minimumPixelWidth);
  }
  return sanitized;
}

/**
 * A width in this map was set by dragging a column edge, so it is already the
 * answer to how wide that column should be. The preset's `minimum` and `maximum` answer
 * a different question - how to size a column nobody has sized - and feed
 * `columnWidthBounds` alone. Clamping an explicit width to them would leave a
 * timestamp column 16px of travel between its floor and ceiling, which reads as
 * a resize handle that does not work. Only the grid's own floor applies, so a
 * column cannot be dragged away to nothing.
 */
export function clampColumnPixelWidth(value: number, minimumPixelWidth = DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH): number {
  return Math.max(normalizeMinimumPixelWidth(minimumPixelWidth), Math.round(value));
}

function resolveStorageKey(
  storageKey: ColumnSizingStorageKey | undefined,
  context: ColumnSizingStorageKeyContext,
): string | undefined {
  const key = typeof storageKey === "function" ? storageKey(context) : storageKey;
  return key && key.trim() !== "" ? key : undefined;
}

function normalizeMinimumPixelWidth(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH;
  }
  return Math.max(1, Math.round(value));
}

function parsePersistedWidths(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  if ("widths" in value) {
    return isPlainObject(value.widths) ? value.widths : null;
  }
  return value;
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

function readLocalStorage(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocalStorage(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Visual preferences are best-effort.
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
