import type { OpenedEdit } from "../core/transition";
import type { CellEditor, CellEditorProps } from "./schema";
import { useGridRuntime } from "./grid-runtime";
import { ownPointerInputAttributes } from "./internal/dom-targets";

/**
 * Draws a column's editor for the edit open in a cell, over the cell's content.
 * Mounted for one edit: `GridCell` keys it by the edit's id. What the editor
 * reports, saves or cancels names that edit, so it does nothing once the edit has
 * ended.
 *
 * Focusable itself, so that a press between the editor's controls leaves focus
 * inside it.
 */
export function CellEditorOverlay({
  editor: Editor,
  edit: { editId, start },
  value,
  row,
  column,
  path,
}: Pick<CellEditorProps, "value" | "row" | "column" | "path"> & {
  readonly editor: CellEditor;
  readonly edit: OpenedEdit;
}) {
  const runtime = useGridRuntime();
  return (
    <div data-grid-part="editor-overlay" tabIndex={-1} {...ownPointerInputAttributes()}>
      <Editor
        editStart={start}
        value={value}
        row={row}
        column={column}
        path={path}
        commit={(newValue, target) => void runtime.commitEdit(editId, newValue, target)}
        cancel={() => void runtime.cancelEdit(editId)}
        setValue={(pendingValue) => void runtime.reportEditValue(editId, { kind: "value", value: pendingValue })}
        clearValue={() => void runtime.reportEditValue(editId, { kind: "nothing" })}
        setUnparsed={() => void runtime.reportEditValue(editId, { kind: "unparsed" })}
      />
    </div>
  );
}
