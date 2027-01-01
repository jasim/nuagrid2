import type { ReactNode } from "react";
import { CellText } from "../../react/cells/CellText";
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
 * Class names for columns that render their own text cells.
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

export function TextCell({ text, resolvedPreset, preset = resolvedPreset.preset }: TextCellProps) {
  return renderTextCell(text, preset);
}

/** The text of a text or identifier column, or of one of a custom kind. */
export function renderTextCell(text: string, preset: ColumnPreset): ReactNode {
  if (preset.kind === "identifier") return <CellText text={text} font="data" tone="muted" />;
  // A cell with an empty text has an empty content box, which a host's style sheet can leave out of a card.
  if (text !== "" && "text" in preset && preset.text.display === "multiLine") {
    return (
      <span className={cn(textCellClassNames.text, textCellClassNames.multiLine)} data-grid-part="text-cell">
        {text}
      </span>
    );
  }
  return <CellText text={text} />;
}
