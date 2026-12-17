import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  CellEditorProps,
  CellEditorStart,
  ParseResult,
} from "../../react/schema";
import { resolvedPresetOf } from "../preset";
import styles from "../column-preset.module.css";
import { focusEditorInput } from "./editor-focus";
import {
  commitParsedOrCancel,
  parseForCommit,
  reportParsed,
} from "./parse-for-commit";

export function TextEditor(props: CellEditorProps) {
  return <TextInputEditor editorProps={props} formatForEdit={rawText} />;
}

const rawText = (value: unknown) => (value == null ? "" : String(value));

export function initialTextEditorValue(
  value: unknown,
  editStart: CellEditorStart,
  formatForEdit: (value: unknown) => string = rawText,
): string {
  if (editStart.gesture === "type") return editStart.typedSeed;
  return formatForEdit(value);
}

/**
 * A text input that opens on the cell's value written by `formatForEdit`, or on
 * the typed seed, and commits what the column's parser reads from its text.
 *
 * The text that writes the cell's value, as it was when the editor opened,
 * names that value: an untouched edit commits the value it started from, even
 * where `formatForEdit` is lossy or the parser would read the text as another
 * value.
 */
export function TextInputEditor({
  editorProps,
  formatForEdit,
}: {
  editorProps: CellEditorProps;
  formatForEdit: (value: unknown) => string;
}) {
  const [opened] = useState(() => ({
    text: initialTextEditorValue(editorProps.value, editorProps.editStart, formatForEdit),
    value: editorProps.value,
    valueText: formatForEdit(editorProps.value),
  }));
  const parse = (text: string): ParseResult =>
    text === opened.valueText
      ? { ok: true, value: opened.value }
      : parseForCommit(editorProps, text);
  const [text, setText] = useState(opened.text);
  // The grid commits the reported value if it closes the edit itself.
  // Report the starting text once, then every change as it is typed.
  useLayoutEffect(() => {
    reportParsed(editorProps, parse(text));
  }, []);
  // Set when Enter was refused because the column cannot parse the text
  // (a number column holding "abc"); cleared by the next change.
  const [refused, setRefused] = useState(false);
  const change = (nextText: string) => {
    setText(nextText);
    setRefused(false);
    reportParsed(editorProps, parse(nextText));
  };
  // Enter commits a value the column can parse. Otherwise the editor stays
  // open, marked invalid, so the text can be fixed or Escape pressed; nothing
  // is written. Blur, Tab and the grid's own closes cancel such an edit.
  const commitFromKey = (target?: "down") => {
    const parsed = parse(text);
    if (!parsed.ok) {
      setRefused(true);
      return;
    }
    editorProps.commit(parsed.value, target);
  };
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preset = resolvedPresetOf(editorProps.column)?.preset;
  const multiLine =
    preset != null &&
    "text" in preset &&
    preset.text.display === "multiLine";

  useEffect(() => {
    const input = multiLine ? textareaRef.current : inputRef.current;
    if (!input) return;
    focusEditorInput(input, editorProps.editStart);
  }, [multiLine, editorProps.editStart]);

  if (multiLine) {
    return (
      <textarea
        ref={textareaRef}
        className={styles.textEditorMultiline}
        data-grid-part="editor-input"
        value={text}
        aria-invalid={refused || undefined}
        onChange={(event) => change(event.target.value)}
        onBlur={() => commitParsedOrCancel(editorProps, parse(text))}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            editorProps.cancel();
            return;
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            commitFromKey();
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
      aria-invalid={refused || undefined}
      onChange={(event) => change(event.target.value)}
      onBlur={() => commitParsedOrCancel(editorProps, parse(text))}
      onKeyDown={(event) => {
        if (event.key === "Escape") editorProps.cancel();
        if (event.key === "Enter") commitFromKey("down");
      }}
    />
  );
}
