import type { CellEditorProps, ParseResult } from "../../react/schema";
import { resolvedPresetOf } from "../preset";

export function parseForCommit(
  props: CellEditorProps,
  text: string,
): ParseResult {
  const resolvedPreset = resolvedPresetOf(props.column);
  return resolvedPreset?.valueCodec.parse
    ? resolvedPreset.valueCodec.parse(text, props)
    : { ok: true, value: text };
}

// Reports what the editor would commit now, so the grid's own closes (listed
// at `CellEditorProps.setValue`) write it. Text the column cannot parse
// reports nothing, and such a close cancels the edit.
export function reportParsed(
  props: CellEditorProps,
  parsed: ParseResult,
): void {
  if (parsed.ok) props.setValue(parsed.value);
  else props.clearValue();
}

// Blur commits text the column can parse; otherwise it cancels and the cell
// keeps its value.
export function commitParsedOrCancel(
  props: CellEditorProps,
  parsed: ParseResult,
  target?: "down",
): void {
  if (parsed.ok) props.commit(parsed.value, target);
  else props.cancel();
}
