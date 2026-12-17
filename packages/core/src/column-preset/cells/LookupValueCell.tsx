import type { CellRenderProps } from "../../react/schema";
import type { LookupPreset } from "../preset";
import type { ResolvedColumnPresetForCell } from "../resolved-preset";
import type { LookupValue, ValueLookup } from "../../lookup";
import { cn } from "../../react/internal/class-names";
import parts from "../parts.module.css";

export function LookupValueCell({
  value,
  isEmpty,
  fallbackLabel,
  preset,
  valueLookup,
}: Omit<CellRenderProps, "value"> & {
  value: LookupValue | null;
  isEmpty: boolean;
  fallbackLabel: string;
  valueLookup: ValueLookup;
  resolvedPreset: ResolvedColumnPresetForCell;
  preset: LookupPreset;
}) {
  if (isEmpty) return null;
  const isForeignKey = preset.kind === "foreignKey";
  if (value == null)
    return <span className={parts.mutedText}>{fallbackLabel}</span>;

  const entry = valueLookup.entryForValue(value);
  if (entry) {
    const content = isForeignKey ? (
      <span className={cn(parts.mono, parts.truncate, parts.foreignKeyLabel)}>
        {entry.label}
      </span>
    ) : (
      <span className={cn(parts.lookupLabel, parts.truncate)}>
        {entry.label}
      </span>
    );
    return preset.renderEntry
      ? preset.renderEntry({
          entry,
          surface: "cell",
          density: "compact",
          defaultContent: content,
        })
      : content;
  }

  return isForeignKey ? (
    <span className={cn(parts.mono, parts.truncate, parts.foreignKeyFallback)}>
      {fallbackLabel}
    </span>
  ) : (
    <span className={parts.mutedText}>{fallbackLabel}</span>
  );
}
