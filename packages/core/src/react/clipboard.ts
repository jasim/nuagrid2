// Copy and paste between the grid's cells and the clipboard, as the tab-separated
// text that spreadsheets use (`core/copy`).
//
// Both read `topics.cellRange` and the level's listed rows, never the mounted
// elements, because a range can reach rows that are out of view.
//
// It is in `src/react` and not in the core because a column's `copy` and
// `parseText` are the renderer's schema, and may read what is loaded outside the
// grid's state, such as the entries of a lookup.

import type { ClipboardEvent } from "react";
import type { CellRange } from "../core/cell-range";
import { rowsOfText, textOfCells } from "../core/copy";
import { ListedRows } from "../core/listed-rows";
import { isEmptyCellValue, LevelPath, RowId, type ColId, type ColumnCopy, type RowKey } from "../core/shared";
import { topics } from "../selectors";
import type { ReactGridRuntime } from "./grid-runtime";
import type { ColumnSchema } from "./schema";

/** A block of pasted text, matched to the cells of the level at `path`. */
export type PlacedPaste = {
  readonly path: LevelPath;
  /** What the columns read, for `writeCells`. */
  readonly cells: readonly { readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown }[];
  /** The text that does not go in, in the order of the block. */
  readonly skipped: readonly SkippedText[];
};

export type SkippedText = {
  readonly text: string;
  /** Null below the last row, and on the blank row, which is not a row yet. */
  readonly rowId: RowId | null;
  /** Null to the right of the last column. */
  readonly colId: ColId | null;
  /**
   * `notEditable`: the user cannot edit the cell. `notParsed`: its column cannot read
   * the text, or the text is empty and the column may not be
   * (`isBackspaceCellClearDisabled`). `noCell`: there is no cell for it.
   */
  readonly why: "notEditable" | "notParsed" | "noCell";
};

/**
 * Matches `block`, rows of fields as `rowsOfText` gives them, to cells from the top
 * left corner of the range, or from the cursor's cell when there is none. A block
 * that fits the range a whole number of times both ways is repeated to fill it.
 * Any other is placed once. Every listed row takes up a line, whatever its kind, so
 * the lines after a subtotal are still on their own rows.
 *
 * It writes nothing: hand its `cells` to `writeCells`. Null when the cursor is on no cell.
 */
export function placePaste(runtime: ReactGridRuntime, block: readonly (readonly string[])[]): PlacedPaste | null {
  const range = runtime.read(topics.cellRange());
  const listedRows = range && runtime.read(topics.listedRows(range.path));
  if (!range || !listedRows) return null;
  const { path } = range;
  const columns = columnsOfLevel(runtime, path);
  const [firstColumn, afterLastColumn] = columnPositionsOf(columns, range);

  const height = block.length;
  const width = block.reduce((widest, line) => Math.max(widest, line.length), 0);
  const isRepeated = (range.to - range.from) % height === 0 && (afterLastColumn - firstColumn) % width === 0;
  const lineCount = isRepeated ? range.to - range.from : height;
  const fieldCount = isRepeated ? afterLastColumn - firstColumn : width;

  const rows = ListedRows.between(listedRows, range.from, range.from + lineCount);
  const entryRowKey = ListedRows.entryRowKey(listedRows);
  const cells: PlacedPaste["cells"][number][] = [];
  const skipped: SkippedText[] = [];
  for (let line = 0; line < lineCount; line++) {
    const row = rows[line] && RowId.rowKey(rows[line].id) !== entryRowKey ? rows[line] : undefined;
    for (let field = 0; field < fieldCount; field++) {
      const text = block[line % height][field % width];
      if (text === undefined) continue; // The line is shorter than the longest.
      const column = columns[firstColumn + field];
      const skip = (why: SkippedText["why"]) =>
        skipped.push({ text, rowId: row?.id ?? null, colId: column?.id ?? null, why });
      if (!row || !column) {
        skip("noCell");
      } else if (!runtime.read(topics.cell(row.id, column.id))?.isEditable) {
        skip("notEditable");
      } else {
        const parsed = column.edit?.parseText?.(text, { row, column, path }) ?? { ok: true, value: text };
        if (!parsed.ok || (column.isBackspaceCellClearDisabled && isEmptyCellValue(parsed.value))) skip("notParsed");
        else cells.push({ rowKey: RowId.rowKey(row.id), colId: column.id, value: parsed.value });
      }
    }
  }
  return { path, cells, skipped };
}

/** Writes the text of `event` to the cells that `placePaste` matches it to, and returns what it did, or null when there was nothing to paste or nowhere to. */
export function pasteFromClipboard(runtime: ReactGridRuntime, event: ClipboardEvent): PlacedPaste | null {
  const placed = placePaste(runtime, rowsOfText(event.clipboardData.getData("text/plain")));
  if (!placed || (placed.cells.length === 0 && placed.skipped.length === 0)) return null;
  event.preventDefault();
  if (placed.cells.length > 0) runtime.writeCells(placed.path, placed.cells);
  return placed;
}

/**
 * Puts the text of the range, or of the cursor's cell, on the clipboard. A lookup
 * column may have to load its labels first, so the text can come after the event.
 * Safari takes such text only when its promise is handed over during the event. A
 * browser that refuses the clipboard is told to the `error` listeners.
 */
export function copyToClipboard(runtime: ReactGridRuntime, event: ClipboardEvent): void {
  const range = runtime.read(topics.cellRange());
  if (!range) return;
  event.preventDefault();
  writeToClipboard(textOfRange(runtime, range)).catch(runtime.reportError);
}

async function writeToClipboard(text: Promise<string>): Promise<void> {
  const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
  await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

/** A column gives what its `copy` says, or the value. A group's heading gives its label in the column that shows it, the one with the expansion control. */
async function textOfRange(runtime: ReactGridRuntime, range: CellRange): Promise<string> {
  const { path } = range;
  const listedRows = runtime.read(topics.listedRows(path));
  const rows = listedRows ? ListedRows.between(listedRows, range.from, range.to) : [];
  const columns = columnsOfLevel(runtime, path);
  const copies = await Promise.all(
    columns.slice(...columnPositionsOf(columns, range)).map(async (column): Promise<ColumnCopy> => {
      const copy = (await column.copy?.({ path, column, rows })) ?? { getValue: (row) => row.values[column.id] };
      return {
        getValue: (row, rowIndex) =>
          row.kind === "group-header" && column.hasExpansionControl
            ? row.source.group?.label
            : copy.getValue(row, rowIndex),
      };
    }),
  );
  return textOfCells(copies, rows);
}

function columnsOfLevel(runtime: ReactGridRuntime, path: LevelPath): readonly ColumnSchema[] {
  return runtime.schema.levels[LevelPath.levelName(path)].columns;
}

/** Where the columns of `range` are among `columns`: the position of its first, and the one after its last. */
function columnPositionsOf(columns: readonly ColumnSchema[], range: CellRange): readonly [number, number] {
  const positionOf = (colId: ColId) => columns.findIndex(({ id }) => id === colId);
  return [positionOf(range.firstColId), positionOf(range.lastColId) + 1];
}
