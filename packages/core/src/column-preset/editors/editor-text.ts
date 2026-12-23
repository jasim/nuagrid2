import { useLayoutEffect, useState } from "react";
import type { CellEditorProps, CommitTarget, ParseResult } from "../../react/schema";
import { resolvedPresetOf } from "../preset";

/** The text an editor holds, what its column reads from it, and how it is changed and saved. */
export type EditorText = {
  readonly text: string;
  /** Whether the column cannot parse the text. Such an edit is not saved, and the editor marks itself. */
  readonly isUnparsed: boolean;
  /**
   * Takes the text the input holds now and reports it to the grid. With
   * `isIncomplete` the input shows more than it can give as text, such as a date
   * without its year, and that is text that cannot be parsed.
   */
  readonly change: (text: string, isIncomplete?: boolean) => void;
  /** Saves the text as a key asks for. Does nothing while the column cannot parse it. */
  readonly commit: (target?: CommitTarget) => void;
};

/**
 * The text of an editor that opens on `initialText`. `valueText` is how it writes
 * the cell's own value, as that was when the editor opened, and text equal to it
 * names that value: an edit that changes nothing writes nothing, even where the
 * text says less than the value or the parser would read it as another.
 */
export function useEditorText(props: CellEditorProps, initialText: string, valueText: string): EditorText {
  const [opened] = useState({ initialText, valueText, value: props.value });
  const [held, setHeld] = useState({ text: opened.initialText, isIncomplete: false });

  const parse = (text: string, isIncomplete: boolean): ParseResult => {
    if (isIncomplete) return { ok: false };
    if (text === opened.valueText) return { ok: true, value: opened.value };
    const { parse: parseText } = resolvedPresetOf(props.column)?.valueCodec ?? {};
    return parseText ? parseText(text, props) : { ok: true, value: text };
  };
  const report = (text: string, isIncomplete: boolean) => {
    const parsed = parse(text, isIncomplete);
    if (!parsed.ok) props.setUnparsed();
    else if (text === opened.valueText) props.clearValue();
    else props.setValue(parsed.value);
  };
  // A typed character is a change the user has already made.
  useLayoutEffect(() => {
    if (props.editStart.kind === "type") report(opened.initialText, false);
  }, []);

  const parsed = parse(held.text, held.isIncomplete);
  return {
    text: held.text,
    isUnparsed: !parsed.ok,
    change(text, isIncomplete = false) {
      setHeld({ text, isIncomplete });
      report(text, isIncomplete);
    },
    commit(target) {
      if (parsed.ok) props.commit(parsed.value, target);
    },
  };
}
