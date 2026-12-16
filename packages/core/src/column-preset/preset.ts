import type {
  CellTextContext,
  ColumnSchema,
  ParseResult,
} from "../react/schema";
import type { LevelRow } from "../core/shared";
import type {
  BuiltInColumnPresetKind,
  ColumnAlign,
  ColumnPresetKind,
  ColumnWidth,
  NumberColorRule,
  SelectOption,
  TextColumnDisplay,
  ZeroDisplay,
} from "./types";
import type { LookupCapabilities } from "../lookup";
import type { LookupEntryRenderer } from "./types";
import type { ResolvedColumnPreset } from "./resolved-preset";

export const GRID_RESOLVED_COLUMN_PRESET: unique symbol = Symbol(
  "nuagrid.columnPreset.resolved",
);

type ColumnWithResolvedPreset<TMeta = unknown> = ColumnSchema & {
  [GRID_RESOLVED_COLUMN_PRESET]?: ResolvedColumnPreset<TMeta>;
};

export type ColumnPresetLayout = {
  align: ColumnAlign;
  width: ColumnWidth;
};

type PresetBase = {
  layout: ColumnPresetLayout;
};

export type IdentifierPreset = PresetBase & { kind: "identifier" };

export type TextPreset = PresetBase & {
  kind: "text";
  text: { display?: TextColumnDisplay };
};

export type NumberDisplay = {
  colorRule?: NumberColorRule;
  zeroDisplay?: ZeroDisplay;
  strong: boolean;
};

export type NumberPreset = PresetBase & {
  kind: "number";
  number: NumberDisplay;
};

export type CurrencyPreset = PresetBase & {
  kind: "currency";
  currency: NumberDisplay;
};

export type PercentagePreset = PresetBase & {
  kind: "percentage";
  percentage: NumberDisplay;
};

export type DatePreset = PresetBase & { kind: "date" };

export type TimestampPreset = PresetBase & { kind: "timestamp" };

export type BooleanPreset = PresetBase & { kind: "boolean" };

export type SelectPreset = PresetBase & {
  kind: "select";
  select: { options: readonly SelectOption[] };
};

export type LookupPreset = PresetBase & {
  kind: "lookupValue";
  lookup: LookupCapabilities;
  renderEntry?: LookupEntryRenderer;
  lookupForRow?: (row: LevelRow) => LookupCapabilities | undefined;
};

export type ForeignKeyPreset = PresetBase & {
  kind: "foreignKey";
  lookup: LookupCapabilities;
  renderEntry?: LookupEntryRenderer;
  lookupForRow?: (row: LevelRow) => LookupCapabilities | undefined;
};

export type CustomPreset = PresetBase & {
  kind: Exclude<ColumnPresetKind, BuiltInColumnPresetKind>;
};

export type ColumnPreset =
  | IdentifierPreset
  | TextPreset
  | NumberPreset
  | CurrencyPreset
  | PercentagePreset
  | DatePreset
  | TimestampPreset
  | BooleanPreset
  | SelectPreset
  | LookupPreset
  | ForeignKeyPreset
  | CustomPreset;

export function isSelectPreset(preset: ColumnPreset): preset is SelectPreset {
  return preset.kind === "select";
}

export function isLookupPreset(
  preset: ColumnPreset,
): preset is LookupPreset | ForeignKeyPreset {
  return preset.kind === "foreignKey" || preset.kind === "lookupValue";
}

export function columnPresetOf(column: ColumnSchema): ColumnPreset | undefined {
  return resolvedPreset(column)?.preset;
}

export function resolvedPreset<TMeta = unknown>(
  column: ColumnSchema,
): ResolvedColumnPreset<TMeta> | undefined {
  return (column as ColumnWithResolvedPreset<TMeta>)[
    GRID_RESOLVED_COLUMN_PRESET
  ];
}

export function columnMeta<TMeta = unknown>(column: ColumnSchema): TMeta | undefined {
  return column.meta as TMeta | undefined;
}

export function columnKind(column: ColumnSchema): ColumnPresetKind | undefined {
  return columnPresetOf(column)?.kind;
}

export function columnWidth(column: ColumnSchema): ColumnWidth | undefined {
  return columnPresetOf(column)?.layout.width;
}

export function columnParser(
  column: ColumnSchema,
): ((value: string, context: CellTextContext) => ParseResult) | undefined {
  return resolvedPreset(column)?.valueCodec.parse;
}

/** The `renderEntry` a lookup column was built with, if any. */
export function lookupEntryRenderer(
  preset: ColumnPreset,
): LookupEntryRenderer | undefined {
  if ("renderEntry" in preset) return preset.renderEntry;
  return undefined;
}

export function lookupCapabilities(
  preset: ColumnPreset,
): LookupCapabilities | undefined {
  if ("lookup" in preset) return preset.lookup;
  return undefined;
}

/** The choices a lookup column's editor offers for `row`: its
 *  `lookupForRow`, or the column's lookup. */
export function rowLookupCapabilities(
  preset: ColumnPreset,
  row: LevelRow,
): LookupCapabilities | undefined {
  if ("lookupForRow" in preset && preset.lookupForRow) {
    return preset.lookupForRow(row) ?? lookupCapabilities(preset);
  }
  return lookupCapabilities(preset);
}
