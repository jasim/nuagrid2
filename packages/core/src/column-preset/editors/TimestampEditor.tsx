import type { CellEditorProps } from "../../react/schema";
import { resolvedPresetOf } from "../preset";
import { TextInputEditor } from "./TextEditor";

/**
 * A timestamp edits as the text its cell shows, the column's format, so the
 * user edits the moment they see rather than the stored instant.
 */
export function TimestampEditor(props: CellEditorProps) {
  return (
    <TextInputEditor
      editorProps={props}
      formatForEdit={(value) =>
        resolvedPresetOf(props.column)?.valueCodec.format(value) ?? ""
      }
    />
  );
}
