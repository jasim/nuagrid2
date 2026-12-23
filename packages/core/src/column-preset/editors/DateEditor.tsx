import { useEffect, useRef } from "react";
import type { CellEditorProps } from "../../react/schema";
import { parsePlainDate } from "../../core/values";
import { focusEditorInput } from "./editor-focus";
import { useEditorText } from "./editor-text";
import { cn } from "../../react/internal/class-names";
import parts from "../parts.module.css";

export function DateEditor(props: CellEditorProps) {
  const valueText = initialDateEditorValue(props.value);
  const { text, isUnparsed, change, commit } = useEditorText(props, valueText, valueText);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!inputRef.current) return;
    focusEditorInput(inputRef.current, props.editStart);
  }, [props.editStart]);

  // A date typed in part has no text, and the input says so only by its validity.
  const read = ({ value, validity }: HTMLInputElement) => change(value, validity.badInput);

  return (
    <input
      ref={inputRef}
      type="date"
      className={cn(parts.mono, parts.dateEditor)}
      data-grid-part="editor-input"
      value={text}
      aria-invalid={isUnparsed || undefined}
      onChange={(event) => read(event.currentTarget)}
      // An empty date typed in part stays empty, which is no change to the browser.
      onKeyUp={(event) => read(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          props.cancel();
        }
        if (event.key === "Enter") commit("down");
      }}
    />
  );
}

// The editor starts from the cell's value however it opens. A typed
// character does not seed it, as it does the text editor: a date input
// cannot show one, so the editor would hold text it does not show. Nor can it
// show a stored value that is not a date: it opens empty, and left that way
// the cell keeps its value.
export function initialDateEditorValue(value: unknown): string {
  return parsePlainDate(String(value ?? ""))?.toString() ?? "";
}
