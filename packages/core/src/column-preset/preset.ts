import type { CellTextContext, ColumnSchema, ParseResult } from "../react/schema";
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
import type { LookupSource } from "../lookup";
import type { LookupEntryRenderer } from "./types";
import type { ResolvedColumnPreset } from "./resolved-preset";

export const GRID_RESOLVED_COLUMN_PRESET: unique symbol = Symbol("nuagrid.columnPreset.resolved");

/** A column as a preset builds it, which carries what it was built from. */
export type ColumnWithResolvedPreset<Meta = unknown> = ColumnSchema & {
  [GRID_RESOLVED_COLUMN_PRESET]?: ResolvedColumnPreset<Meta>;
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
  isStrong: boolean;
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

/** A preset whose values are numbers. */
export type NumericPreset = NumberPreset | CurrencyPreset | PercentagePreset;

export type DatePreset = PresetBase & { kind: "date" };

export type TimestampPreset = PresetBase & { kind: "timestamp" };

export type BooleanPreset = PresetBase & { kind: "boolean" };

export type SelectPreset = PresetBase & {
  kind: "select";
  select: { options: readonly SelectOption[] };
};

export type LookupValuePreset = PresetBase & {
  kind: "lookupValue";
  lookup: LookupSource;
  renderEntry?: LookupEntryRenderer;
  getLookupForRow?: (row: LevelRow) => LookupSource | undefined;
};

export type ForeignKeyPreset = PresetBase & {
  kind: "foreignKey";
  lookup: LookupSource;
  renderEntry?: LookupEntryRenderer;
  getLookupForRow?: (row: LevelRow) => LookupSource | undefined;
};

/** A preset whose values are keys of a lookup. */
export type LookupPreset = LookupValuePreset | ForeignKeyPreset;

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
  | CustomPreset;

/** A preset whose cells show numbers, and whose highlighted cells are summed. */
export function isNumericPreset(preset: ColumnPreset): preset is NumericPreset {
  return preset.kind === "number" || preset.kind === "currency" || preset.kind === "percentage";
}

export function isSelectPreset(preset: ColumnPreset): preset is SelectPreset {
  return preset.kind === "select";
}

export function isLookupPreset(preset: ColumnPreset): preset is LookupPreset {
  return preset.kind === "foreignKey" || preset.kind === "lookupValue";
}

export function columnPresetOf(column: ColumnSchema): ColumnPreset | undefined {
  return resolvedPresetOf(column)?.preset;
}

export function resolvedPresetOf<Meta = unknown>(column: ColumnSchema): ResolvedColumnPreset<Meta> | undefined {
  return (column as ColumnWithResolvedPreset<Meta>)[GRID_RESOLVED_COLUMN_PRESET];
}

export function columnMetaOf<Meta = unknown>(column: ColumnSchema): Meta | undefined {
  return column.meta as Meta | undefined;
}

export function columnKindOf(column: ColumnSchema): ColumnPresetKind | undefined {
  return columnPresetOf(column)?.kind;
}

export function columnWidthOf(column: ColumnSchema): ColumnWidth | undefined {
  return columnPresetOf(column)?.layout.width;
}

export function columnParserOf(
  column: ColumnSchema,
): ((text: string, context: CellTextContext) => ParseResult) | undefined {
  return resolvedPresetOf(column)?.valueCodec.parse;
}

/** The `renderEntry` a lookup column was built with, if any. */
export function lookupEntryRendererOf(preset: ColumnPreset): LookupEntryRenderer | undefined {
  if ("renderEntry" in preset) return preset.renderEntry;
  return undefined;
}

export function lookupSourceOf(preset: ColumnPreset): LookupSource | undefined {
  if ("lookup" in preset) return preset.lookup;
  return undefined;
}

/** The choices a lookup column's editor offers for `row`: its
 *  `getLookupForRow`, or the column's lookup. */
export function lookupSourceForRow(preset: ColumnPreset, row: LevelRow): LookupSource | undefined {
  if ("getLookupForRow" in preset && preset.getLookupForRow) {
    return preset.getLookupForRow(row) ?? lookupSourceOf(preset);
  }
  return lookupSourceOf(preset);
}
