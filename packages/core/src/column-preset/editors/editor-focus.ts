import type { CellEditorStart } from "../../react/schema";

type EditorInputControl = HTMLInputElement | HTMLTextAreaElement;

const TEXT_SELECTION_INPUT_TYPES = new Set([
  "",
  "email",
  "password",
  "search",
  "tel",
  "text",
  "url",
]);

// Focus an input-like editor for how its edit started: on a typed start the
// caret goes to the end of the input's text, where an editor that takes the
// typed seed holds it; any other start selects the text for overwrite.
export function focusEditorInput(
  input: EditorInputControl,
  editStart: CellEditorStart,
): void {
  input.focus();

  if (editStart.gesture === "type") {
    if (supportsTextSelection(input)) {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
    return;
  }

  input.select();
}

function supportsTextSelection(input: EditorInputControl): boolean {
  return (
    input instanceof HTMLTextAreaElement ||
    TEXT_SELECTION_INPUT_TYPES.has(input.type)
  );
}
