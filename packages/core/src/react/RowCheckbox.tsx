// The cells at the start of a level whose schema says `rowHeaderColumn:
// "empty-selectable-cell"`: one in each row and one in the header. They are not of a
// column, so the cursor never stops on one and a copy leaves them out. They stay in
// view when the columns scroll sideways.
//
// A checkbox has no click handler of its own (the grid's outer mouse handler
// detects it via `data-grid-part="row-header-control"`) and is not a tab stop:
// Shift+Space selects the rows of the range. What a press does is in
// `selectRowsByPress` and `selectLevelByPress`.

import { Check } from "lucide-react";
import { useMemo, type RefObject } from "react";
import primitives from "../column-preset/primitives/primitives.module.css";
import { ListedRows } from "../core/listed-rows";
import { RowId, type LevelPath } from "../core/shared";
import { topics, type SelectedRowsView } from "../selectors";
import { returnFocusToGridOnRemoval } from "./dom-requests";
import { useGridRuntime, useTopic, type ReactGridRuntime } from "./grid-runtime";

/** The start of a row. It is empty in a row that cannot be selected, whose columns then stay in line. */
export function RowCheckboxCell({
  isSelectable,
  isSelected,
}: {
  readonly isSelectable: boolean;
  readonly isSelected: boolean;
}) {
  return (
    <div role="rowheader" data-grid-part="row-header-cell" data-frozen="true">
      {isSelectable ? <Checkbox label="Select row" isChecked={isSelected} /> : null}
    </div>
  );
}

/** The start of the header, whose checkbox is on while every row of the level that can be selected is. */
export function LevelCheckboxCell({ path }: { readonly path: LevelPath }) {
  const runtime = useGridRuntime();
  const selectedRows = useTopic(runtime, topics.selectedRows());
  const rowSequence = useTopic(runtime, topics.rowSequence(path));
  // Counted again only when the level lists other rows, because it costs as much as there are.
  const selectableRowCount = useMemo(() => selectableRowCountOf(runtime, path), [runtime, path, rowSequence]);
  return (
    <div role="columnheader" data-grid-part="row-header-header-cell" data-frozen="true">
      <Checkbox label="Select all rows" isChecked={isEveryRowSelected(selectedRows, path, selectableRowCount)} />
    </div>
  );
}

/**
 * Selects the row whose checkbox was pressed, or deselects it if it is selected.
 * With Shift, selects every row from `lastSelected` to it as listed now, unless that
 * one is no longer selected or is of another level.
 */
export function selectRowsByPress(
  runtime: ReactGridRuntime,
  rowId: RowId,
  hasShift: boolean,
  lastSelected: RefObject<RowId | null>,
): void {
  const isSelected = (each: RowId) => runtime.read(topics.row(each))?.isSelected === true;
  const rows = runtime.read(topics.listedRows(RowId.levelPath(rowId)));
  const last = lastSelected.current;
  const from = rows && hasShift && last !== null && isSelected(last) ? ListedRows.positionOf(rows, last) : -1;
  if (rows && from >= 0) {
    const to = ListedRows.positionOf(rows, rowId);
    const rowIds = ListedRows.selectableRowIdsBetween(rows, Math.min(from, to), Math.max(from, to) + 1);
    runtime.dispatch({ do: "setRowsSelected", rowIds, areSelected: true });
  } else {
    runtime.dispatch({ do: "setRowsSelected", rowIds: [rowId], areSelected: !isSelected(rowId) });
  }
  if (isSelected(rowId)) lastSelected.current = rowId;
}

/** Selects every row of the level whose header checkbox was pressed, or deselects them if all are selected. */
export function selectLevelByPress(runtime: ReactGridRuntime, path: LevelPath): void {
  const isOn = isEveryRowSelected(runtime.read(topics.selectedRows()), path, selectableRowCountOf(runtime, path));
  runtime.dispatch({ do: "setAllRowsSelected", path, areSelected: !isOn });
}

/** Whether the level has rows that can be selected, `selectableRowCount` of them, and all are selected. */
function isEveryRowSelected(selectedRows: SelectedRowsView, path: LevelPath, selectableRowCount: number): boolean {
  const selectedCount = selectedRows.filter((rowId) => RowId.levelPath(rowId) === path).length;
  return selectedCount > 0 && selectedCount === selectableRowCount;
}

function selectableRowCountOf(runtime: ReactGridRuntime, path: LevelPath): number {
  const rows = runtime.read(topics.listedRows(path));
  return rows ? ListedRows.selectableRowIdsBetween(rows, 0, ListedRows.count(rows)).length : 0;
}

function Checkbox({ label, isChecked }: { readonly label: string; readonly isChecked: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-label={label}
      aria-checked={isChecked}
      data-grid-part="row-header-control"
      tabIndex={-1}
      ref={returnFocusToGridOnRemoval}
    >
      <span className={primitives.checkbox} data-checked={isChecked ? "true" : undefined}>
        {isChecked ? <Check aria-hidden="true" className={primitives.checkboxIcon} /> : null}
      </span>
    </button>
  );
}
