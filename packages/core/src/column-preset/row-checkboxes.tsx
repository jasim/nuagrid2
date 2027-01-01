// The checkboxes that a level can have for its `rowSelector`. The grid knows nothing of them:
// it takes the press, and they only show what is selected.

import { Check, Minus } from "lucide-react";
import type { RowSelector } from "../react/schema";
import primitives from "./primitives/primitives.module.css";

/** A checkbox at the start of each row, and one in the header that is on when every row of the level is selected. */
export const rowCheckboxes: RowSelector = {
  renderInRow: ({ isSelected }) => <Checkbox label="Select row" checked={isSelected} />,
  renderInHeader: ({ selected }) => (
    <Checkbox label="Select all rows" checked={selected === "some" ? "mixed" : selected === "all"} />
  ),
};

/** It is no tab stop and takes no focus, because the grid is one tab stop, where Shift+Space selects the row. */
function Checkbox({ label, checked }: { readonly label: string; readonly checked: boolean | "mixed" }) {
  const Mark = checked === "mixed" ? Minus : Check;
  return (
    <span role="checkbox" aria-label={label} aria-checked={checked} className={primitives.checkbox}>
      {checked ? <Mark aria-hidden="true" className={primitives.checkboxIcon} /> : null}
    </span>
  );
}
