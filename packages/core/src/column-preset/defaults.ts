import type { ComponentType, ReactNode } from "react";
import type {
  CellEditBehavior,
  CellEditGesture,
  CellEditorProps,
  CellTextContext,
  ParseResult,
  CellRenderProps,
} from "../react/schema";
import type { ColumnAlign, ColumnPresetKind, ColumnWidth } from "./types";
import type { ColumnPreset } from "./preset";
import type { ResolvedColumnPreset } from "./resolved-preset";
import {
  formatCurrency,
  formatDate,
  formatNumber,
  formatPercentage,
  formatText,
  formatTimestamp,
} from "./format";
import { finiteNumericValue } from "../core/values";
import {
  parseBoolean,
  parseDate,
  parseNumericInput,
  parseText,
  parseTimestamp,
} from "./parse";
import { TextEditor } from "./editors/TextEditor";
import { NumericEditor } from "./editors/NumericEditor";
import { DateEditor } from "./editors/DateEditor";
import { TimestampEditor } from "./editors/TimestampEditor";
import { BooleanEditor } from "./editors/BooleanEditor";
import { SelectEditor } from "./editors/SelectEditor";
import { LookupValueEditor } from "./editors/LookupValueEditor";
import { renderWithResolvedPreset } from "./render";
import { displayTimeZone } from "./display-zone";
import type { FilterType } from "../core/filter/model";

export type KindDefaults = {
  align: ColumnAlign;
  width: ColumnWidth;
  createEditBehavior?: (preset: ColumnPreset) => CellEditBehavior;
  sortable: boolean;
  groupable: boolean;
  format: (value: unknown) => string;
  parse: (text: string, context: CellTextContext) => ParseResult;
  compare: (a: unknown, b: unknown) => number;
  /** The filter type the kind gives its columns; none for a custom kind. */
  filterType: FilterType | undefined;
  renderer: (
    resolvedPreset: ResolvedColumnPreset<unknown>,
  ) => (props: CellRenderProps) => ReactNode;
  getEditor?: (preset: ColumnPreset) => ComponentType<CellEditorProps>;
};

/** Orders values by the locale collation of the text `format` writes. */
export function compareByText(
  format: (value: unknown) => string,
): (a: unknown, b: unknown) => number {
  return (a, b) => format(a).localeCompare(format(b));
}

const textCompare = compareByText(formatText);

const numberCompare = (a: unknown, b: unknown) => {
  const an = finiteNumericValue(a);
  const bn = finiteNumericValue(b);
  if (an !== null && bn !== null) return an - bn;
  return textCompare(a, b);
};

export function defaultsFor(kind: ColumnPresetKind): KindDefaults {
  switch (kind) {
    case "identifier":
      return base({
        align: "left",
        width: "compact",
        createEditBehavior: undefined,
        groupable: false,
        filterType: "text",
      });
    case "number":
      return base({
        align: "right",
        width: "numeric",
        groupable: false,
        format: formatNumber,
        parse: parseNumericInput,
        compare: numberCompare,
        filterType: "number",
        getEditor: () => NumericEditor,
      });
    case "currency":
      return base({
        align: "right",
        width: "numeric",
        groupable: false,
        format: formatCurrency,
        parse: parseNumericInput,
        compare: numberCompare,
        filterType: "number",
        getEditor: () => NumericEditor,
      });
    case "percentage":
      return base({
        align: "right",
        width: "numeric",
        groupable: false,
        format: formatPercentage,
        parse: parseNumericInput,
        compare: numberCompare,
        filterType: "number",
        getEditor: () => NumericEditor,
      });
    case "date":
      return base({
        align: "left",
        width: "date",
        format: (value) => formatDate(value, displayTimeZone()),
        parse: parseDate,
        filterType: "date",
        getEditor: () => DateEditor,
      });
    case "timestamp":
      // No date-picker editor: `<input type="date">` has nowhere to put the
      // time component, so offering one would quietly drop it on commit.
      return base({
        align: "left",
        width: "timestamp",
        format: (value) => formatTimestamp(value, displayTimeZone()),
        parse: (value) => parseTimestamp(value, displayTimeZone()),
        filterType: "timestamp",
        getEditor: () => TimestampEditor,
      });
    case "boolean":
      return base({
        align: "center",
        width: "compact",
        parse: parseBoolean,
        filterType: "boolean",
        getEditor: () => BooleanEditor,
      });
    case "select":
      return base({
        align: "left",
        width: "select",
        filterType: "select",
        getEditor: () => SelectEditor,
      });
    case "foreignKey":
    case "lookupValue":
      return base({
        align: "left",
        width: "foreignKey",
        filterType: "lookup",
        getEditor: () => LookupValueEditor,
      });
    case "text":
      return base({ filterType: "text" });
    default:
      return base({ width: "content" });
  }
}

function base(overrides: Partial<KindDefaults>): KindDefaults {
  return {
    align: "left",
    width: "fill",
    sortable: true,
    groupable: true,
    createEditBehavior: (preset) => ({
      editor: (overrides.getEditor ?? (() => TextEditor))(preset),
      startsOn: DEFAULT_PRESET_EDIT_GESTURES,
    }),
    format: formatText,
    parse: parseText,
    compare: textCompare,
    filterType: undefined,
    renderer: renderWithResolvedPreset,
    getEditor: () => TextEditor,
    ...overrides,
  };
}

export const DEFAULT_PRESET_EDIT_GESTURES: readonly CellEditGesture[] = [
  "enter",
  "type",
  "doubleClick",
];
