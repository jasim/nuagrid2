import type { CSSProperties, ReactNode } from "react";
import type { RowId, RowNode } from "../../core/shared";
import { topics } from "../../selectors";
import { returnFocusToGridOnRemoval } from "../dom-requests";
import { useGridRuntime, useTopic } from "../grid-runtime";
import type { ColumnSchema } from "../schema";
import { ChevronDown, ChevronRight } from "./chevron-icons";

/**
 * Wraps cell content with the row's expansion control, a chevron button that
 * expands or collapses the rows under the row, or where it has none, its detail
 * levels. The content stands as far in as the row's `depth`, by the CSS variable
 * `--nua-grid-tree-depth`. The button has no click handler of its own (the grid's
 * outer mouse handler detects it via `data-grid-part="expand-chevron"`) and is not
 * a tab stop (`tabIndex={-1}`), because pressing Space while the cursor
 * is on the cell toggles expansion, and so does Enter unless the cell can be
 * edited or has an action.
 */
export function ExpandableCellFrame({ rowId, children }: { rowId: RowId; children?: ReactNode }) {
  const view = useTopic(useGridRuntime(), topics.row(rowId));
  // A row with nothing to expand, such as a leaf of a tree, keeps the chevron's space but not its button.
  const canExpand = view !== undefined && (view.canExpandRow || view.canExpandDetails);
  const isExpanded = view !== undefined && (view.canExpandRow ? view.isRowExpanded : view.isDetailsExpanded);
  const depth = view?.depth ?? 0;

  const expansionControl = canExpand ? (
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
      data-expandable={canExpand ? "true" : undefined}
      data-expanded={canExpand ? String(isExpanded) : undefined}
      style={depth > 0 ? ({ "--nua-grid-tree-depth": depth } as CSSProperties) : undefined}
    >
      <span data-grid-part="expand-content">{children}</span>
      {expansionControl}
    </span>
  );
}

/**
 * Wraps `column` so that its cells draw the row's expansion control, and stand as
 * far in as the row does. The control toggles the rows under the row, or where it
 * has none, its detail levels: on click, on Space, and on Enter unless the cell can
 * be edited or has an action. On a heading they show the label of the group and how
 * many rows it holds, in place of the column's own content, and the keys work in
 * every column.
 */
export function addExpansionControl(column: ColumnSchema): ColumnSchema {
  const renderCell = column.renderCell;
  return {
    ...column,
    hasExpansionControl: true,
    renderCell: (props) => (
      <ExpandableCellFrame rowId={props.row.id}>
        {props.row.kind === "group-header" ? <GroupLabel node={props.row.source} /> : renderCell(props)}
      </ExpandableCellFrame>
    ),
  };
}

function GroupLabel({ node: { group } }: { readonly node: RowNode }) {
  if (!group) return null;
  return (
    <>
      <span data-grid-part="group-label">{group.label}</span>
      <span data-grid-part="group-count">({group.count})</span>
    </>
  );
}
