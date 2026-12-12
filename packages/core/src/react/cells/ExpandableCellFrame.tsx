import { createContext, useContext, type ReactNode } from "react";
import type { GridPath, RowId } from "../../core/shared";
import type { ColumnSchema } from "../schema";
import { ChevronDown, ChevronRight } from "./chevron-icons";

export interface RowExpansionController {
  readonly canExpand: (path: GridPath, rowId: RowId) => boolean;
  readonly isExpanded: (rowId: RowId) => boolean;
  readonly toggle: (rowId: RowId) => void;
}

export const RowExpansionContext = createContext<RowExpansionController | null>(
  null,
);

export function ExpandableCellFrame({
  path,
  rowId,
  children,
}: {
  path: GridPath;
  rowId: RowId;
  children?: ReactNode;
}) {
  const expansion = useContext(RowExpansionContext);
  const enabled = expansion ? expansion.canExpand(path, rowId) : false;
  const isExpanded = enabled && expansion ? expansion.isExpanded(rowId) : false;

  const expansionControl = enabled ? (
    <button
      type="button"
      data-grid-part="expand-chevron"
      aria-label={isExpanded ? "Collapse row" : "Expand row"}
      aria-expanded={isExpanded}
      onClick={(event) => {
        event.stopPropagation();
        expansion?.toggle(rowId);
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
    renderCell: (props) => (
      <ExpandableCellFrame path={props.path} rowId={props.row.id}>
        {renderCell(props)}
      </ExpandableCellFrame>
    ),
  };
}
