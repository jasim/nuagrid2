import type { ColumnSchema } from "../react/schema";
import type { ColId, LevelPath } from "../core/shared";
import { columnPresetOf } from "./preset";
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

export function templateColumnsWithOverrides(
  columns: readonly ColumnSchema[],
  overrides: ColumnSizingOverrides,
  minimumPixelWidth = DEFAULT_COLUMN_MINIMUM_PIXEL_WIDTH,
  minimumWidths?: ColumnWidthMinimums,
  fillFloors?: Readonly<Record<ColId, number>>,
): string {
  return columns
    .map((column) => {
      const width = overrides[column.id];
      if (width === undefined)
        return trackForColumnWidth(columnPresetOf(column)?.layout.width, minimumWidths, fillFloors?.[column.id]);
      return `${clampColumnPixelWidth(width, minimumPixelWidth)}px`;
    })
    .join(" ");
}

/**
 * A width in this map was set by dragging a column edge, so it is already the
 * answer to how wide that column should be. The preset's `min` and `max` answer
 * a different question - how to size a column nobody has sized - and feed
 * `trackForColumnWidth` alone. Clamping an explicit width to them would leave a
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

/**
 * The track each named width resolves to: a pixel floor and either a pixel
 * ceiling or a keyword. `content` has no floor of its own, so it stays a bare
 * `max-content` unless an app gives it one.
 */
const NAMED_WIDTH_TRACKS: Record<NamedColumnWidth, { min: number | null; max: number | "max-content" | "1fr" }> = {
  compact: { min: 48, max: "max-content" },
  content: { min: null, max: "max-content" },
  fill: { min: 0, max: "1fr" },
  numeric: { min: 80, max: 112 },
  date: { min: 112, max: 128 },
  timestamp: { min: 144, max: 160 },
  select: { min: 96, max: "max-content" },
  foreignKey: { min: 144, max: 220 },
};

/**
 * The CSS track for a preset width. `fillFloorPixels` raises the floor of a
 * `fill` track (one whose ceiling is `1fr`), so it never shrinks below its
 * header; other tracks ignore it.
 */
export function trackForColumnWidth(
  width: ColumnWidth | undefined,
  minimumWidths?: ColumnWidthMinimums,
  fillFloorPixels = 0,
): string {
  if (!width) return fillTrack(0, fillFloorPixels);
  if (typeof width === "object" && "track" in width) return width.track;
  if (typeof width === "object") {
    const min = width.min ?? 0;
    const max = width.max ?? width.ideal;
    return max === undefined ? `minmax(${Math.max(min, fillFloorPixels)}px, 1fr)` : `minmax(${min}px, ${max}px)`;
  }
  const { min, max } = namedWidthBounds(width, minimumWidths);
  if (max === "1fr") return fillTrack(min ?? 0, fillFloorPixels);
  const maxTrack = typeof max === "number" ? `${max}px` : max;
  if (min === null) return maxTrack;
  return `minmax(${min === 0 ? "0" : `${min}px`}, ${maxTrack})`;
}

function fillTrack(min: number, floor: number): string {
  const px = Math.max(min, floor);
  return `minmax(${px === 0 ? "0" : `${px}px`}, 1fr)`;
}

/**
 * The floor and ceiling a named width resolves to, after an app's floors:
 * the numbers behind `trackForColumnWidth`'s track.
 */
export function namedWidthBounds(
  width: NamedColumnWidth,
  minimumWidths?: ColumnWidthMinimums,
): { min: number | null; max: number | "max-content" | "1fr" } {
  const track = NAMED_WIDTH_TRACKS[width];
  const floor = minimumWidths?.[width];
  const min = floor === undefined || !Number.isFinite(floor) ? track.min : Math.max(track.min ?? 0, Math.round(floor));
  const max = typeof track.max === "number" ? Math.max(track.max, min ?? 0) : track.max;
  return { min, max };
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
