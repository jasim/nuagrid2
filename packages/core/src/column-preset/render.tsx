import type { ReactNode } from "react";
import type { CellRenderProps } from "../react/schema";
import type { ResolvedColumnPreset } from "./resolved-preset";
import {
  isLookupPreset,
  isSelectPreset,
  type BooleanPreset,
  type ColumnPreset,
  type CurrencyPreset,
  type DatePreset,
  type ForeignKeyPreset,
  type LookupPreset,
  type NumberPreset,
  type PercentagePreset,
  type SelectPreset,
  type TimestampPreset,
} from "./preset";
import { TextCell } from "./cells/TextCell";
import { NumericCell } from "./cells/NumericCell";
import { DateCell } from "./cells/DateCell";
import { BooleanCell } from "./cells/BooleanCell";
import { SelectCell } from "./cells/SelectCell";
import { LookupValueCell } from "./cells/LookupValueCell";
import type { LookupValue } from "../lookup";
import { finiteNumericValue } from "../core/values";

export function renderWithResolvedPreset<TMeta = unknown>(
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
): (props: CellRenderProps) => ReactNode {
  return (props) => renderContent(resolvedColumnPreset, props);
}

function renderContent<TMeta = unknown>(
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
  props: CellRenderProps,
): ReactNode {
  const columnPreset = resolvedColumnPreset.preset;
  if (isNumericPreset(columnPreset)) {
    const numeric = numericCellValue(
      props.value,
      resolvedColumnPreset,
      columnPreset,
    );
    return (
      <NumericCell
        {...propsWithValue(props, numeric.value)}
        text={numeric.text}
        resolvedPreset={resolvedColumnPreset}
        preset={columnPreset}
      />
    );
  }
  if (isTemporalPreset(columnPreset)) {
    return (
      <DateCell
        {...propsWithValue(
          props,
          resolvedColumnPreset.valueCodec.format(props.value),
        )}
        rawValue={props.value}
        resolvedPreset={resolvedColumnPreset}
        preset={columnPreset}
      />
    );
  }
  if (isBooleanPreset(columnPreset)) {
    return (
      <BooleanCell
        {...props}
        resolvedPreset={resolvedColumnPreset}
        preset={columnPreset}
      />
    );
  }
  if (isSelectPreset(columnPreset)) {
    return (
      <SelectCell
        {...propsWithValue(
          props,
          resolvedColumnPreset.valueCodec.format(props.value),
        )}
        resolvedPreset={resolvedColumnPreset}
        preset={columnPreset}
      />
    );
  }
  if (isLookupPreset(columnPreset)) {
    const lookup = lookupCellValue(props.value);
    return (
      <LookupValueCell
        {...propsWithValue(props, lookup.value)}
        empty={lookup.empty}
        resolvedPreset={resolvedColumnPreset}
        preset={columnPreset}
        fallbackLabel={resolvedColumnPreset.valueCodec.format(props.value)}
        valueLookup={columnPreset.lookup.valueLookup}
      />
    );
  }
  return (
    <TextCell
      {...propsWithValue(
        props,
        resolvedColumnPreset.valueCodec.format(props.value),
      )}
      resolvedPreset={resolvedColumnPreset}
      preset={columnPreset}
    />
  );
}

function propsWithValue<TValue>(
  props: CellRenderProps,
  value: TValue,
): Omit<CellRenderProps, "value"> & { value: TValue } {
  return { ...props, value };
}

function numericCellValue<TMeta>(
  rawValue: unknown,
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
  preset: NumberPreset | CurrencyPreset | PercentagePreset,
): { value: number | null; text: string } {
  const value = finiteNumericValue(rawValue);
  const isEmpty = value === null || value === 0;
  const display =
    preset.kind === "number"
      ? preset.number
      : preset.kind === "currency"
        ? preset.currency
        : preset.percentage;
  const text =
    isEmpty && display.zeroDisplay === "blank"
      ? ""
      : isEmpty && display.zeroDisplay === "dot"
        ? "·"
        : resolvedColumnPreset.valueCodec.format(rawValue);
  return { value, text };
}

function lookupCellValue(value: unknown): {
  value: LookupValue | null;
  empty: boolean;
} {
  if (value == null || value === "") return { value: null, empty: true };
  if (typeof value === "string" || typeof value === "number") {
    return { value, empty: false };
  }
  return { value: null, empty: false };
}

function isNumericPreset(
  preset: ColumnPreset,
): preset is NumberPreset | CurrencyPreset | PercentagePreset {
  return (
    preset.kind === "number" ||
    preset.kind === "currency" ||
    preset.kind === "percentage"
  );
}

function isTemporalPreset(
  preset: ColumnPreset,
): preset is DatePreset | TimestampPreset {
  return preset.kind === "date" || preset.kind === "timestamp";
}

function isBooleanPreset(preset: ColumnPreset): preset is BooleanPreset {
  return preset.kind === "boolean";
}

