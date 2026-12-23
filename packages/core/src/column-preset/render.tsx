import type { ReactNode } from "react";
import { CellText, type CellTextTone } from "../react/cells/CellText";
import type { CellRenderProps } from "../react/schema";
import { isEmptyCellValue } from "../core/shared";
import { finiteNumericValue } from "../core/values";
import type { ResolvedColumnPreset } from "./resolved-preset";
import {
  isLookupPreset,
  type ColumnPreset,
  type CurrencyPreset,
  type LookupPreset,
  type NumberDisplay,
  type NumberPreset,
  type PercentagePreset,
} from "./preset";
import { BooleanIcon } from "./cells/BooleanIcon";
import { renderTextCell } from "./cells/TextCell";
import { TimestampCell } from "./cells/TimestampCell";

/**
 * Draws a column's cells as its kind does. A cell that shows only text is
 * returned as a `CellText`, not as a component that would render one: the grid
 * reads its text and draws it without an element of its own.
 */
export function createPresetCellRenderer<Meta = unknown>(
  resolvedPreset: ResolvedColumnPreset<Meta>,
): (props: CellRenderProps) => ReactNode {
  const { preset, valueCodec } = resolvedPreset;
  return ({ value }) => renderContent(value, preset, valueCodec.format);
}

function renderContent(value: unknown, preset: ColumnPreset, format: (value: unknown) => string): ReactNode {
  if (isNumericPreset(preset)) return renderNumber(value, numberDisplayOf(preset), format);
  if (isLookupPreset(preset)) return renderLookupValue(value, preset, format);
  switch (preset.kind) {
    case "date":
      return <CellText text={format(value)} font="data" tone="muted" />;
    case "timestamp":
      return <TimestampCell value={value} text={format(value)} />;
    case "boolean":
      if (typeof value === "boolean") return <BooleanIcon value={value} />;
      // A value that is not a boolean (`1`, `"t"` from a database) is shown as
      // its text, muted, as the other kinds show a value they cannot read.
      return isEmptyCellValue(value) ? null : <CellText text={format(value)} tone="muted" />;
    default:
      return renderTextCell(format(value), preset);
  }
}

function renderNumber(rawValue: unknown, display: NumberDisplay, format: (value: unknown) => string): ReactNode {
  const value = finiteNumericValue(rawValue);
  const isNullOrZero = value === null || value === 0;
  const text =
    isNullOrZero && display.zeroDisplay === "blank"
      ? ""
      : isNullOrZero && display.zeroDisplay === "dot"
        ? "·"
        : format(rawValue);
  return <CellText text={text} font="number" tone={numberTone(value, text, display)} />;
}

function numberTone(value: number | null, text: string, { isStrong, colorRule }: NumberDisplay): CellTextTone {
  if (text === "·") return "placeholder";
  if (value === null || value === 0) return "empty";
  if (isStrong) return "strong";
  if (colorRule === "signed") return value > 0 ? "positive" : "negative";
  return colorRule ?? "plain";
}

function renderLookupValue(value: unknown, preset: LookupPreset, format: (value: unknown) => string): ReactNode {
  if (value == null || value === "") return null;
  const isForeignKey = preset.kind === "foreignKey";
  if (typeof value !== "string" && typeof value !== "number") return <CellText text={format(value)} tone="muted" />;

  const entry = preset.lookup.valueLookup.getEntryForValue(value);
  if (!entry) {
    return isForeignKey ? (
      <CellText text={format(value)} font="data" tone="placeholder" />
    ) : (
      <CellText text={format(value)} tone="muted" />
    );
  }
  const defaultContent = isForeignKey ? (
    <CellText text={entry.label} font="data" tone="link" />
  ) : (
    <CellText text={entry.label} />
  );
  return preset.renderEntry
    ? preset.renderEntry({ entry, surface: "cell", density: "compact", defaultContent })
    : defaultContent;
}

function isNumericPreset(preset: ColumnPreset): preset is NumberPreset | CurrencyPreset | PercentagePreset {
  return preset.kind === "number" || preset.kind === "currency" || preset.kind === "percentage";
}

function numberDisplayOf(preset: NumberPreset | CurrencyPreset | PercentagePreset): NumberDisplay {
  return preset.kind === "number" ? preset.number : preset.kind === "currency" ? preset.currency : preset.percentage;
}
