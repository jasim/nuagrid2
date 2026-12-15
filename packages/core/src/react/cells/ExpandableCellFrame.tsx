import { createContext, useContext, type ReactNode } from "react";
import { capabilitiesFor, type RowId } from "../../core/shared";
import { topics, type LevelId } from "../../selectors";
import { useGridRuntime, useTopic } from "../grid-runtime";
import type { ColumnSchema, LevelSchema } from "../schema";
import { ChevronDown, ChevronRight } from "./chevron-icons";

/** The level a cell is drawn in. */
export const GridLevelContext = createContext<{ readonly id: LevelId; readonly schema: LevelSchema } | null>(null);

/** A cell's content with the chevron that shows or hides the row's child levels. */
export function ExpandableCellFrame({ rowId, children }: { rowId: RowId; children?: ReactNode }) {
  const runtime = useGridRuntime();
  const level = useContext(GridLevelContext);
  if (!level) throw new Error("ExpandableCellFrame must be used inside a grid cell");
  const view = useTopic(runtime, topics.row(level.id, rowId));
  // A row that can never expand, such as a summary, keeps the chevron's space but not its button.
  const enabled =
    view !== undefined && level.schema.childLevels.length > 0 && capabilitiesFor(view.row.kind).expandable === "toggle";
  const isExpanded = view?.detailsExpanded ?? false;

  const expansionControl = enabled ? (
    <button
      type="button"
      data-grid-part="expand-chevron"
      aria-label={isExpanded ? "Collapse row" : "Expand row"}
      aria-expanded={isExpanded}
      onClick={(event) => {
        event.stopPropagation();
        runtime.dispatch({ do: "toggleDetails", level: level.id, row: rowId });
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
