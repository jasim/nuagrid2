import { useEffect } from "react";
import type { CellEditorProps } from "../../react/schema";

export function BooleanEditor(props: CellEditorProps) {
  useEffect(() => {
    // Only a cell drawn as checked (`true`) turns off; a cleared cell, a
    // `false` and a value drawn as text turn on.
    props.commit(props.value !== true);
  }, []);
  return null;
}
