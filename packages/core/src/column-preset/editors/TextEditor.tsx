import { useEffect, useRef, type KeyboardEvent } from "react";
import type { CellEditorProps, CellEditorStart } from "../../react/schema";
import { resolvedPresetOf } from "../preset";
import styles from "../column-preset.module.css";
import { focusEditorInput } from "./editor-focus";
import { useEditorText } from "./editor-text";

export function TextEditor(props: CellEditorProps) {
  return <TextInputEditor editorProps={props} formatForEdit={rawText} />;
}

const rawText = (value: unknown) => (value == null ? "" : String(value));

export function initialTextEditorValue(
  value: unknown,
  editStart: CellEditorStart,
  formatForEdit: (value: unknown) => string = rawText,
): string {
  if (editStart.kind === "type") return editStart.typedSeed;
  return formatForEdit(value);
}

/**
 * A text input that opens on the cell's value written by `formatForEdit`, or on
 * the typed seed, and saves what the column's parser reads from its text.
 */
export function TextInputEditor({
  editorProps,
  formatForEdit,
}: {
  editorProps: CellEditorProps;
  formatForEdit: (value: unknown) => string;
}) {
  const { text, isUnparsed, change, commit } = useEditorText(
    editorProps,
    initialTextEditorValue(editorProps.value, editorProps.editStart, formatForEdit),
    formatForEdit(editorProps.value),
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preset = resolvedPresetOf(editorProps.column)?.preset;
  const multiLine = preset != null && "text" in preset && preset.text.display === "multiLine";

  useEffect(() => {
    const input = multiLine ? textareaRef.current : inputRef.current;
    if (!input) return;
    focusEditorInput(input, editorProps.editStart);
  }, [multiLine, editorProps.editStart]);

  const cancelFromKey = (event: KeyboardEvent) => {
    event.preventDefault();
    editorProps.cancel();
  };

  if (multiLine) {
    return (
      <textarea
        ref={textareaRef}
        className={styles.textEditorMultiline}
        data-grid-part="editor-input"
        value={text}
        aria-invalid={isUnparsed || undefined}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") cancelFromKey(event);
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            commit();
          }
        }}
      />
    );
  }

  return (
    <input
      ref={inputRef}
      data-grid-part="editor-input"
      value={text}
      aria-invalid={isUnparsed || undefined}
      onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") cancelFromKey(event);
        if (event.key === "Enter") commit("down");
      }}
    />
  );
}
