import { useEffect, useRef, type RefObject } from "react";
import type { CellEditorStart } from "../../react/schema";

type EditorInputControl = HTMLInputElement | HTMLTextAreaElement;

const TEXT_SELECTION_INPUT_TYPES = new Set(["", "email", "password", "search", "tel", "text", "url"]);

/**
 * Focuses the input of an editor when it opens, for how its edit started
 * (`focusEditorInput`). Only once: in development, StrictMode runs the effects of
 * a row again when it moves among the others, and text selected then, in the
 * middle of an edit, would be lost to the next key.
 */
export function useFocusOnOpen(inputRef: RefObject<EditorInputControl | null>, editStart: CellEditorStart): void {
  const hasFocused = useRef(false);
  useEffect(() => {
    if (!inputRef.current || hasFocused.current) return;
    hasFocused.current = true;
    focusEditorInput(inputRef.current, editStart);
  }, [inputRef, editStart]);
}

// Focus an input-like editor for how its edit started: on a typed start the
// caret goes to the end of the input's text, where an editor that takes the
// typed seed holds it; any other start selects the text for overwrite.
function focusEditorInput(input: EditorInputControl, editStart: CellEditorStart): void {
  input.focus();

  if (editStart.kind === "type") {
    if (canSetSelectionRange(input)) {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
    return;
  }

  input.select();
}

function canSetSelectionRange(input: EditorInputControl): boolean {
  return input instanceof HTMLTextAreaElement || TEXT_SELECTION_INPUT_TYPES.has(input.type);
}
