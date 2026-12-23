import type { ReactNode } from "react";
import type { RowId } from "../../core/shared";
import { topics } from "../../selectors";
import { returnFocusToGridOnRemoval } from "../dom-requests";
import { useGridRuntime, useTopic } from "../grid-runtime";
import type { ColumnSchema } from "../schema";
import { ChevronDown, ChevronRight } from "./chevron-icons";

/**
 * Wraps cell content with a chevron button that expands or collapses the row's
 * detail levels. The button has no click handler of its own (the grid's outer
 * mouse handler detects it via `data-grid-part="expand-chevron"`) and is not
 * a tab stop (`tabIndex={-1}`), because pressing Space while the cursor
 * is on the cell toggles expansion, and so does Enter unless the cell can be
 * edited.
 */
export function ExpandableCellFrame({ rowId, children }: { rowId: RowId; children?: ReactNode }) {
  const view = useTopic(useGridRuntime(), topics.row(rowId));
  // A row that can never expand, such as a summary, keeps the chevron's space but not its button.
  const enabled = view?.canExpandDetails ?? false;
  const isExpanded = view?.isDetailsExpanded ?? false;

  const expansionControl = enabled ? (
    <button
      type="button"
      data-grid-part="expand-chevron"
      tabIndex={-1}
      ref={returnFocusToGridOnRemoval}
      aria-label={isExpanded ? "Collapse row" : "Expand row"}
      aria-expanded={isExpanded}
    >
      {isExpanded ? (
        <ChevronDown aria-hidden="true" size={14} strokeWidth={1.75} />
      ) : (
        <ChevronRight aria-hidden="true" size={14} strokeWidth={1.75} />
      )}
    </button>
  ) : (
    <span data-grid-part="expand-placeholder" />
  );

  return (
    <span
      data-grid-part="expand-cell"
      data-expandable={enabled ? "true" : undefined}
      data-expanded={enabled ? String(isExpanded) : undefined}
    >
      <span data-grid-part="expand-content">{children}</span>
      {expansionControl}
    </span>
  );
}

/** Wraps `column` so each cell renders a details expansion chevron and toggles details on click, on Space, and on Enter unless the cell can be edited. */
export function withDetailsExpansionControl(column: ColumnSchema): ColumnSchema {
  const renderCell = column.renderCell;
  return {
    ...column,
    hasDetailsExpansionControl: true,
    renderCell: (props) => <ExpandableCellFrame rowId={props.row.id}>{renderCell(props)}</ExpandableCellFrame>,
  };
}
