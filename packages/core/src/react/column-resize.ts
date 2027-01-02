// The widths that people give columns: by dragging the edge of a column in its header, or by
// pressing it twice, which makes the column as wide as its content.
//
// A width belongs to a column of a level name, so that all open levels of the name, such as
// the lines of two orders, have the same. `NuagridRoot` holds the widths while the grid is
// drawn. The host keeps them from one visit to the next.

import { createContext, type PointerEvent as ReactPointerEvent } from "react";
import { clampDraggedWidth, type ColumnWidths } from "../column-preset/column-sizing";
import { trackForColumn } from "../column-preset/width";
import { LevelPath, type ColId } from "../core/shared";
import { columnElementsOf, headerCellOf, levelBoxesOf } from "./internal/dom-targets";
import type { GridSchema } from "./schema";

/** The widths that people gave columns, by the name of the level that has them. */
export type ColumnWidthsByLevelName = Readonly<Record<string, ColumnWidths>>;

/** Is given all the widths that people gave columns of the level name, not only the one that changed. */
export type ColumnWidthsListener = (levelName: string, widths: ColumnWidths) => void;

/**
 * Brings the widths from `NuagridRoot` to the nested levels. The rows between them do not render
 * when a width changes, so the widths cannot come down as props.
 */
export const ColumnWidthsContext = createContext<ColumnWidthsByLevelName>({});

type ColumnEdge = { readonly path: LevelPath; readonly colId: ColId };

/**
 * Follows the pointer from the press on a column's edge until it is released: `setWidths` at
 * each move, and `reportWidths` once at the end, if it moved. The column starts from the width
 * it has on the screen, which for one that fills is in no schema.
 */
export function dragColumnEdge(
  press: ReactPointerEvent<HTMLElement>,
  { path, colId }: ColumnEdge,
  columnWidths: ColumnWidthsByLevelName,
  setWidths: ColumnWidthsListener | undefined,
  reportWidths: ColumnWidthsListener | undefined,
): void {
  const levelName = LevelPath.levelName(path);
  const handle = press.target as HTMLElement;
  const widthAtPress = headerCellOf(handle)?.getBoundingClientRect().width ?? 0;
  const { pointerId, clientX: pressedAt } = press;
  let widths = columnWidths[levelName];

  const drag = new AbortController();
  const followPointer = ({ clientX }: PointerEvent) => {
    if (clientX === pressedAt && widths === columnWidths[levelName]) return;
    widths = { ...widths, [colId]: clampDraggedWidth(widthAtPress + clientX - pressedAt) };
    setWidths?.(levelName, widths);
  };
  const endDrag = () => {
    drag.abort();
    if (widths !== columnWidths[levelName]) reportWidths?.(levelName, widths);
  };
  // The handle gets the pointer's events until it is released, also outside the grid.
  handle.setPointerCapture(pointerId);
  handle.addEventListener("pointermove", followPointer, { signal: drag.signal });
  handle.addEventListener("pointerup", endDrag, { signal: drag.signal });
  handle.addEventListener("pointercancel", endDrag, { signal: drag.signal });
}

/**
 * The widths of a level name once a column is as wide as the widest of its header and its mounted
 * cells, in every open level of the name. It is never wider than the grid's `box`, so that the
 * edge of a column of long texts stays within reach.
 *
 * This is the one place where a width comes from text. It is measured once and kept as a
 * number, so the rows stay in line, and the column as it is when other rows are mounted.
 */
export function fitColumnToContent(
  schema: GridSchema,
  box: HTMLElement,
  { path, colId }: ColumnEdge,
  columnWidths: ColumnWidthsByLevelName,
): ColumnWidths {
  const levelName = LevelPath.levelName(path);
  const widths = columnWidths[levelName];
  const tracks = schema.levels[levelName].columns.map((column) =>
    column.id === colId ? "max-content" : trackForColumn(column, widths),
  );
  const contentWidths = levelBoxesOf(box, levelName).flatMap((levelBox) => {
    const tracksBefore = levelBox.style.getPropertyValue("--nua-grid-template-columns");
    levelBox.style.setProperty("--nua-grid-template-columns", tracks.join(" "));
    const measured = columnElementsOf(levelBox, colId).map((element) => element.getBoundingClientRect().width);
    levelBox.style.setProperty("--nua-grid-template-columns", tracksBefore);
    return measured;
  });
  const widest = contentWidths.reduce((widest, width) => Math.max(widest, width), 0);
  return { ...widths, [colId]: clampDraggedWidth(Math.min(Math.ceil(widest), box.clientWidth)) };
}
