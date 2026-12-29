import type { CellEditorProps } from "../../react/schema";
import { percentText } from "../format";
import { TextInputEditor } from "./TextEditor";

/** A percentage edits as the number its cell shows before the `%`: 0.4 as `40`. */
export function PercentageEditor(props: CellEditorProps) {
  return <TextInputEditor editorProps={props} formatForEdit={percentText} />;
}
