import type { CellEditorProps } from "../../react/schema";
import { finiteNumericValue } from "../../core/values";
import { TextInputEditor } from "./TextEditor";

/** A percentage edits as the number its cell shows before the `%`: 0.4 as `40`. */
export function PercentageEditor(props: CellEditorProps) {
  return <TextInputEditor editorProps={props} formatForEdit={percentText} />;
}

function percentText(value: unknown): string {
  const fraction = finiteNumericValue(value);
  // Fifteen digits are what a number holds exactly: 0.07 is 7 and not 7.000000000000001.
  if (fraction !== null) return String(Number((fraction * 100).toPrecision(15)));
  return value == null ? "" : String(value);
}
