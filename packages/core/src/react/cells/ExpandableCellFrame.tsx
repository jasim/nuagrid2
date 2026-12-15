import { useContext, type ReactNode } from "react";
import type { RowId } from "../../core/shared";
import { topics } from "../../selectors";
import { GridLevelContext, reportBadData, useGridRuntime, useTopic } from "../grid-runtime";
import type { ColumnSchema } from "../schema";
import { ChevronDown, ChevronRight } from "./chevron-icons";

/** A cell's content with the chevron that shows or hides the row's child levels. */
export function ExpandableCellFrame({ rowId, children }: { rowId: RowId; children?: ReactNode }) {
  const runtime = useGridRuntime();
  const levelId = useContext(GridLevelContext);
  if (levelId === null) throw new Error("ExpandableCellFrame must be used inside a grid cell");
  const view = useTopic(runtime, topics.row(levelId, rowId));
  // A row that can never expand, such as a summary, keeps the chevron's space but not its button.
  const enabled = view?.canExpandDetails ?? false;
  const isExpanded = view?.detailsExpanded ?? false;

  const expansionControl = enabled ? (
    <button
      type="button"
      data-grid-part="expand-chevron"
      aria-label={isExpanded ? "Collapse row" : "Expand row"}
      aria-expanded={isExpanded}
      onClick={(event) => {
        event.stopPropagation();
        reportBadData(
          runtime.dispatch({ do: "setDetailsExpanded", level: levelId, row: rowId, expanded: !isExpanded }),
        );
      }}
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

export function withRowExpansionColumn(column: ColumnSchema): ColumnSchema {
  const renderCell = column.renderCell;
  return {
    ...column,
    renderCell: (props) => <ExpandableCellFrame rowId={props.row.id}>{renderCell(props)}</ExpandableCellFrame>,
  };
}
