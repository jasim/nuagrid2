import type { ComponentType, ReactNode } from "react";
import {
  DEFAULT_CELL_EDIT_GESTURES,
  type CellEditBehavior,
  type CellEditorProps,
  type CellTextContext,
  type ParseResult,
  type CellRenderProps,
} from "../react/schema";
import type { ColumnAlign, ColumnPresetKind, ColumnWidth } from "./types";
import type { ColumnPreset } from "./preset";
import type { ResolvedColumnPreset } from "./resolved-preset";
import { formatCurrency, formatDate, formatNumber, formatPercentage, formatText, formatTimestamp } from "./format";
import { finiteNumericValue } from "../core/values";
import { parseBoolean, parseDate, parseNumber, parsePercentage, parseText, parseTimestamp } from "./parse";
import { TextEditor } from "./editors/TextEditor";
import { NumericEditor } from "./editors/NumericEditor";
import { PercentageEditor } from "./editors/PercentageEditor";
import { DateEditor } from "./editors/DateEditor";
import { TimestampEditor } from "./editors/TimestampEditor";
import { BooleanEditor } from "./editors/BooleanEditor";
import { SelectEditor } from "./editors/SelectEditor";
import { LookupValueEditor } from "./editors/LookupValueEditor";
import { createPresetCellRenderer } from "./render";
import { displayTimeZone } from "./display-zone";
import type { FilterType } from "../core/filter";

export type KindDefaults = {
  align: ColumnAlign;
  width: ColumnWidth;
  createEditBehavior?: (preset: ColumnPreset) => CellEditBehavior;
  isGroupable: boolean;
  format: (value: unknown) => string;
  parse: (text: string, context: CellTextContext) => ParseResult;
  compare: (a: unknown, b: unknown) => number;
  /** The filter type the kind gives its columns; none for a custom kind. */
  filterType: FilterType | undefined;
  createCellRenderer: (resolvedPreset: ResolvedColumnPreset<unknown>) => (props: CellRenderProps) => ReactNode;
  getEditor?: (preset: ColumnPreset) => ComponentType<CellEditorProps>;
};

/** Orders values by the locale collation of the text `format` writes. */
export function createTextComparator(format: (value: unknown) => string): (a: unknown, b: unknown) => number {
  return (a, b) => format(a).localeCompare(format(b));
}

const textCompare = createTextComparator(formatText);

const numberCompare = (a: unknown, b: unknown) => {
  const aNumber = finiteNumericValue(a);
  const bNumber = finiteNumericValue(b);
  if (aNumber !== null && bNumber !== null) return aNumber - bNumber;
  return textCompare(a, b);
};

export function defaultsFor(kind: ColumnPresetKind): KindDefaults {
  switch (kind) {
    case "identifier":
      return base({
        align: "right",
        width: "compact",
        createEditBehavior: undefined,
        isGroupable: false,
        filterType: "text",
      });
    case "number":
      return base({
        align: "right",
        width: "numeric",
        isGroupable: false,
        format: formatNumber,
        parse: parseNumber,
        compare: numberCompare,
        filterType: "number",
        getEditor: () => NumericEditor,
      });
    case "currency":
      return base({
        align: "right",
        width: "numeric",
        isGroupable: false,
        format: formatCurrency,
        parse: parseNumber,
        compare: numberCompare,
        filterType: "number",
        getEditor: () => NumericEditor,
      });
    case "percentage":
      return base({
        align: "right",
        width: "numeric",
        isGroupable: false,
        format: formatPercentage,
        parse: parsePercentage,
        compare: numberCompare,
        filterType: "number",
        getEditor: () => PercentageEditor,
      });
    case "date":
      return base({
        align: "left",
        width: "date",
        format: (value) => formatDate(value, displayTimeZone()),
        parse: parseDate,
        filterType: "date",
        getEditor: () => DateEditor,
        createEditBehavior: () => ({
          editor: DateEditor,
          startsOn: DEFAULT_CELL_EDIT_GESTURES,
          isOpeningKeyLeftToBrowser: true,
        }),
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
        // Its editor flips the value as it opens, so Tab only stops on the cell.
        createEditBehavior: () => ({
          editor: BooleanEditor,
          startsOn: DEFAULT_CELL_EDIT_GESTURES.filter((gesture) => gesture !== "tab"),
        }),
      });
    case "select":
      return base({
        align: "left",
        width: "select",
        filterType: "select",
        getEditor: () => SelectEditor,
        createEditBehavior: () => ({
          editor: SelectEditor,
          startsOn: DEFAULT_CELL_EDIT_GESTURES,
          isOpeningKeyLeftToBrowser: true,
        }),
      });
    case "foreignKey":
    case "lookupValue":
      return base({
        align: "left",
        width: "foreignKey",
        filterType: "lookup",
        getEditor: () => LookupValueEditor,
        createEditBehavior: () => ({
          editor: LookupValueEditor,
          startsOn: DEFAULT_CELL_EDIT_GESTURES,
          isOpeningKeyLeftToBrowser: true,
        }),
      });
    case "text":
      return base({ filterType: "text" });
    default:
      return base({ width: { minimum: 96, maximum: 160 } });
  }
}

function base(overrides: Partial<KindDefaults>): KindDefaults {
  return {
    align: "left",
    width: "fill",
    isGroupable: true,
    createEditBehavior: (preset) => ({
      editor: (overrides.getEditor ?? (() => TextEditor))(preset),
      startsOn: DEFAULT_CELL_EDIT_GESTURES,
    }),
    format: formatText,
    parse: parseText,
    compare: textCompare,
    filterType: undefined,
    createCellRenderer: createPresetCellRenderer,
    getEditor: () => TextEditor,
    ...overrides,
  };
}
