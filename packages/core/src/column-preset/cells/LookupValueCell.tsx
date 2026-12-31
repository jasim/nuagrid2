import { CellText } from "../../react/cells/CellText";
import type { LookupValue } from "../../lookup";
import type { LookupPreset } from "../preset";
import { useLookupEntry } from "../use-lookup-entry";

/**
 * A lookup value as the label of its entry, and as `text`, the value itself, until that is
 * loaded. It is a component and not a `CellText` alone, because the label comes later than
 * the row, or changes, and the grid does not draw the cell again for that.
 */
export function LookupValueCell({
  value,
  text,
  preset,
}: {
  readonly value: LookupValue;
  readonly text: string;
  readonly preset: LookupPreset;
}) {
  const entry = useLookupEntry(preset.lookup.valueLookup, value);
  const isForeignKey = preset.kind === "foreignKey";
  if (!entry) {
    return isForeignKey ? (
      <CellText text={text} font="data" tone="placeholder" />
    ) : (
      <CellText text={text} tone="muted" />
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
