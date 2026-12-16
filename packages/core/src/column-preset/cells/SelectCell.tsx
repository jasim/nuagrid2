import type { CellRenderProps } from "../../react/schema";
import type { SelectPreset } from "../preset";
import type { ResolvedColumnPresetForCell } from "../resolved-preset";
import styles from "../column-preset.module.css";

export function SelectCell({
  value,
}: Omit<CellRenderProps, "value"> & {
  value: string;
  resolvedPreset: ResolvedColumnPresetForCell;
  preset: SelectPreset;
}) {
  if (value === "") return null;
  return <span className={styles.textCell}>{value}</span>;
}
