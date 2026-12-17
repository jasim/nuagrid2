import type { CellRenderProps } from "../../react/schema";
import type { SelectPreset } from "../preset";
import type { ResolvedColumnPresetForCell } from "../resolved-preset";
import styles from "../column-preset.module.css";

export function SelectCell({
  text,
}: CellRenderProps & {
  text: string;
  resolvedPreset: ResolvedColumnPresetForCell;
  preset: SelectPreset;
}) {
  if (text === "") return null;
  return <span className={styles.textCell}>{text}</span>;
}
