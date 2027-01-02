import type { ReactNode } from "react";
import { CellText, type CellTextTone } from "../react/cells/CellText";
import type { CellRenderProps } from "../react/schema";
import { isEmptyCellValue } from "../core/shared";
import { finiteNumericValue } from "../core/values";
import type { ResolvedColumnPreset } from "./resolved-preset";
import {
  isLookupPreset,
  isNumericPreset,
  type ColumnPreset,
  type LookupPreset,
  type NumberDisplay,
  type NumericPreset,
} from "./preset";
import { isLookupValue } from "../lookup";
import { BooleanIcon } from "./cells/BooleanIcon";
import { LookupValueCell } from "./cells/LookupValueCell";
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
  let text: string;
  if (isNullOrZero && display.zeroDisplay === "blank") text = "";
  else if (isNullOrZero && display.zeroDisplay === "dot") text = "·";
  else text = format(rawValue);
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
  if (isEmptyCellValue(value)) return null;
  const text = format(value);
  if (!isLookupValue(value)) return <CellText text={text} tone="muted" />;
  return <LookupValueCell value={value} text={text} preset={preset} />;
}

function numberDisplayOf(preset: NumericPreset): NumberDisplay {
  switch (preset.kind) {
    case "number":
      return preset.number;
    case "currency":
      return preset.currency;
    case "percentage":
      return preset.percentage;
  }
}
