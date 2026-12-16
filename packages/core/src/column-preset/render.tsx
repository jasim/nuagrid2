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
  resolvedPreset: ResolvedColumnPreset<TMeta>,
): (props: CellRenderProps) => ReactNode {
  return (props) => renderContent(resolvedPreset, props);
}

function renderContent<TMeta = unknown>(
  resolvedPreset: ResolvedColumnPreset<TMeta>,
  props: CellRenderProps,
): ReactNode {
  const preset = resolvedPreset.preset;
  if (isNumericPreset(preset)) {
    const numeric = numericCellValue(
      props.value,
      resolvedPreset,
      preset,
    );
    return (
      <NumericCell
        {...propsWithValue(props, numeric.value)}
        text={numeric.text}
        resolvedPreset={resolvedPreset}
        preset={preset}
      />
    );
  }
  if (isTemporalPreset(preset)) {
    return (
      <DateCell
        {...propsWithValue(
          props,
          resolvedPreset.valueCodec.format(props.value),
        )}
        rawValue={props.value}
        resolvedPreset={resolvedPreset}
        preset={preset}
      />
    );
  }
  if (isBooleanPreset(preset)) {
    return (
      <BooleanCell
        {...props}
        resolvedPreset={resolvedPreset}
        preset={preset}
      />
    );
  }
  if (isSelectPreset(preset)) {
    return (
      <SelectCell
        {...propsWithValue(
          props,
          resolvedPreset.valueCodec.format(props.value),
        )}
        resolvedPreset={resolvedPreset}
        preset={preset}
      />
    );
  }
  if (isLookupPreset(preset)) {
    const lookup = lookupCellValue(props.value);
    return (
      <LookupValueCell
        {...propsWithValue(props, lookup.value)}
        empty={lookup.empty}
        resolvedPreset={resolvedPreset}
        preset={preset}
        fallbackLabel={resolvedPreset.valueCodec.format(props.value)}
        valueLookup={preset.lookup.valueLookup}
      />
    );
  }
  return (
    <TextCell
      {...propsWithValue(
        props,
        resolvedPreset.valueCodec.format(props.value),
      )}
      resolvedPreset={resolvedPreset}
      preset={preset}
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
  resolvedPreset: ResolvedColumnPreset<TMeta>,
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
        : resolvedPreset.valueCodec.format(rawValue);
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

