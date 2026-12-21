import type { ReactNode } from "react";
import type { RowId } from "../../core/shared";
import { topics } from "../../selectors";
import { useGridRuntime, useTopic } from "../grid-runtime";
import type { ColumnSchema } from "../schema";
import { ChevronDown, ChevronRight } from "./chevron-icons";

/**
 * A cell's content with the chevron that shows or hides the row's child
 * levels. The chevron has no handler of its own: the grid's one pointer
 * handler finds it by its part name. It is not a tab stop: only the cursor's
 * cell is, and no key expands a row yet.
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

export function withDetailsExpansionControl(column: ColumnSchema): ColumnSchema {
  const renderCell = column.renderCell;
  return {
    ...column,
    renderCell: (props) => <ExpandableCellFrame rowId={props.row.id}>{renderCell(props)}</ExpandableCellFrame>,
  };
}
