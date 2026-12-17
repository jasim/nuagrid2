import type { CellRenderProps } from "../../react/schema";
import { cn } from "../../react/internal/class-names";
import type { ColumnPreset } from "../preset";
import type { ResolvedColumnPresetForCell } from "../resolved-preset";
import styles from "../column-preset.module.css";

export type TextCellProps = CellRenderProps & {
  /** What the cell shows: `value` as its column formats it. */
  text: string;
  resolvedPreset: ResolvedColumnPresetForCell;
  preset?: ColumnPreset;
};

/**
 * Class names the built-in text cells use, for columns that render their own.
 *
 * A `renderCell` override that wraps `defaultContent` keeps the built-in
 * cell's truncation and clamping. One that builds the cell body from scratch
 * replaces them; apply these to keep such a cell lined up with the columns
 * beside it.
 */
export const textCellClassNames = {
  text: styles.textCell,
  identifier: styles.identifierTextCell,
  multiLine: styles.multiLineTextCell,
} as const;

function textCellClassNameFor(preset: ColumnPreset): string {
  const display = "text" in preset ? preset.text.display : undefined;
  return cn(
    preset.kind === "identifier"
      ? textCellClassNames.identifier
      : textCellClassNames.text,
    display === "multiLine" && textCellClassNames.multiLine,
  );
}

export function TextCell({
  text,
  resolvedPreset,
  preset = resolvedPreset.preset,
}: TextCellProps) {
  return (
    <span className={textCellClassNameFor(preset)} data-grid-part="text-cell">
      {text}
    </span>
  );
}
