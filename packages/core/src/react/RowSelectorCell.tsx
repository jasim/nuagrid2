// The cells at the start of a level whose schema has a `rowSelector`: one in each row and
// one in the header. They are not of a column, so the cursor never stops on one and a copy
// leaves them out. They stay in view when the columns scroll sideways.
//
// The grid draws the cells and takes the presses on them, and the level's `rowSelector`
// draws what is in them. So what it draws needs no handler: the grid's outer mouse handler
// finds the press via `data-grid-part="row-header-control"`, sends `toggleRowSelected` for
// one on a row, and for one on the header calls `selectLevelByPress`.

import { useMemo } from "react";
import { ListedRows } from "../core/listed-rows";
import type { LevelPath, LevelRow } from "../core/shared";
import { topics } from "../selectors";
import { useGridRuntime, useTopic, type ReactGridRuntime } from "./grid-runtime";
import type { LevelSelectorProps, RowSelector } from "./schema";

/** The start of a row. It is empty in a row that cannot be selected, whose columns then stay in line. */
export function RowSelectorCell({
  rowSelector,
  row,
  isSelectable,
  isSelected,
}: {
  readonly rowSelector: RowSelector;
  readonly row: LevelRow;
  readonly isSelectable: boolean;
  readonly isSelected: boolean;
}) {
  return (
    <div role="rowheader" data-grid-part="row-header-cell" data-frozen="true">
      {isSelectable ? (
        <div data-grid-part="row-header-control">{rowSelector.renderInRow({ row, isSelected })}</div>
      ) : null}
    </div>
  );
}

/** The start of the header. It is empty in a grid of `rowSelection: "single"`, whose columns then stay in line. */
export function LevelSelectorCell({
  rowSelector: { renderInHeader },
  path,
}: {
  readonly rowSelector: RowSelector;
  readonly path: LevelPath;
}) {
  const { rowSelection } = useGridRuntime();
  return (
    <div role="columnheader" data-grid-part="row-header-header-cell" data-frozen="true">
      {renderInHeader && rowSelection === "multiple" ? (
        <LevelSelector renderInHeader={renderInHeader} path={path} />
      ) : null}
    </div>
  );
}

function LevelSelector({
  renderInHeader,
  path,
}: {
  readonly renderInHeader: NonNullable<RowSelector["renderInHeader"]>;
  readonly path: LevelPath;
}) {
  const runtime = useGridRuntime();
  const selectedRowCount = useTopic(runtime, topics.selectedRowCount(path));
  const rowSequence = useTopic(runtime, topics.rowSequence(path));
  // Counted again only when the level lists other rows, because it costs as much as there are.
  const selectableRowCount = useMemo(() => selectableRowCountOf(runtime, path), [runtime, path, rowSequence]);
  const selected = selectedOf(selectedRowCount, selectableRowCount);
  return <div data-grid-part="row-header-control">{renderInHeader({ path, selected })}</div>;
}

/** Selects every row of the level whose header was pressed at its start, or deselects them if all are selected. */
export function selectLevelByPress(runtime: ReactGridRuntime, path: LevelPath): void {
  const selected = selectedOf(runtime.read(topics.selectedRowCount(path)), selectableRowCountOf(runtime, path));
  runtime.dispatch({ do: "setAllRowsSelected", path, areSelected: selected !== "all" });
}

/** Whether none, some or all of a level's `selectableRowCount` rows are selected, when `selectedRowCount` of them are. */
function selectedOf(selectedRowCount: number, selectableRowCount: number): LevelSelectorProps["selected"] {
  if (selectedRowCount === 0) return "none";
  return selectedRowCount === selectableRowCount ? "all" : "some";
}

function selectableRowCountOf(runtime: ReactGridRuntime, path: LevelPath): number {
  const rows = runtime.read(topics.listedRows(path));
  return rows ? ListedRows.selectableRowIdsBetween(rows, 0, ListedRows.count(rows)).length : 0;
}
