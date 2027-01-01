// Copy and paste between the grid's cells and the clipboard, as the tab-separated
// text that spreadsheets use (`core/copy`).
//
// Both read `topics.cellRange`, or `topics.selectedRows` in a grid of
// `interactionMode: "row"`, and the level's listed rows, never the mounted elements,
// because these can be of rows that are out of view.
//
// It is in `src/react` and not in the core because a column's `copy` and
// `parseText` are the renderer's schema, and may read what is loaded outside the
// grid's state, such as the entries of a lookup.

import type { ClipboardEvent } from "react";
import type { CellRange } from "../core/cell-range";
import { rowsOfText, textOfCells } from "../core/copy";
import { ListedRows } from "../core/listed-rows";
import {
  isEmptyCellValue,
  LevelPath,
  RowId,
  type ColId,
  type ColumnCopy,
  type LevelRow,
  type RowKey,
} from "../core/shared";
import { topics } from "../selectors";
import type { ReactGridRuntime } from "./grid-runtime";
import type { CellTextContext, ColumnSchema, ParseResult } from "./schema";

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
  /** Null below the last row, and on the blank row when the block began above it. */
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
 * the lines after a subtotal are still on their own rows. The blank row takes the
 * first line of a block that begins on it, and becomes a new row as when it is typed
 * in. A paste adds no other row, so a block that begins above ends before it.
 *
 * The cells are settled during the call, so the user may move the cursor at once. What
 * their columns read from the text can come later, such as when a lookup has to search
 * for it.
 *
 * It writes nothing: hand its `cells` to `writeCells`. Null when the block is empty or
 * the cursor is on no cell.
 */
export function placePaste(
  runtime: ReactGridRuntime,
  block: readonly (readonly string[])[],
): Promise<PlacedPaste> | null {
  const range = runtime.read(topics.cellRange());
  const listedRows = range && runtime.read(topics.listedRows(range.path));
  if (!range || !listedRows || block.length === 0) return null;
  const { path } = range;
  const columns = columnsOfLevel(runtime, path);
  const [firstColumn, afterLastColumn] = columnPositionsOf(columns, range);

  const height = block.length;
  const width = block.reduce((widest, line) => Math.max(widest, line.length), 0);
  const isRepeated = (range.to - range.from) % height === 0 && (afterLastColumn - firstColumn) % width === 0;
  const lineCount = isRepeated ? range.to - range.from : height;
  const fieldCount = isRepeated ? afterLastColumn - firstColumn : width;

  const rows = ListedRows.between(listedRows, range.from, range.from + lineCount);
  const placedTexts: PlacedText[] = [];
  for (let line = 0; line < lineCount; line++) {
    const isBelowLastRow = !rows[line] || (line > 0 && ListedRows.isEntryRow(listedRows, rows[line].id));
    const row = isBelowLastRow ? undefined : rows[line];
    for (let field = 0; field < fieldCount; field++) {
      const text = block[line % height][field % width];
      if (text === undefined) continue; // The line is shorter than the longest.
      const column = columns[firstColumn + field];
      if (!row || !column) {
        placedTexts.push({ text, rowId: row?.id ?? null, colId: column?.id ?? null, why: "noCell" });
      } else if (!runtime.read(topics.cell(row.id, column.id))?.isEditable) {
        placedTexts.push({ text, rowId: row.id, colId: column.id, why: "notEditable" });
      } else {
        placedTexts.push({ text, rowId: row.id, column, parsed: parseTextFor({ row, column, path }, text) });
      }
    }
  }
  return readPlacedTexts(path, placedTexts);
}

/** A field of the block: skipped already, or for a cell, with what its column reads from it. */
type PlacedText =
  | SkippedText
  | {
      readonly text: string;
      readonly rowId: RowId;
      readonly column: ColumnSchema;
      readonly parsed: ParseResult | Promise<ParseResult>;
    };

function parseTextFor(context: CellTextContext, text: string): ParseResult | Promise<ParseResult> {
  return context.column.edit?.parseText?.(text, context) ?? { ok: true, value: text };
}

async function readPlacedTexts(path: LevelPath, placedTexts: readonly PlacedText[]): Promise<PlacedPaste> {
  const cells: PlacedPaste["cells"][number][] = [];
  const skipped: SkippedText[] = [];
  const results = await Promise.all(placedTexts.map((placed) => ("why" in placed ? undefined : placed.parsed)));
  placedTexts.forEach((placed, index) => {
    if ("why" in placed) {
      skipped.push(placed);
      return;
    }
    const { text, rowId, column } = placed;
    const parsed = results[index]!;
    if (!parsed.ok || (column.isBackspaceCellClearDisabled && isEmptyCellValue(parsed.value))) {
      skipped.push({ text, rowId, colId: column.id, why: "notParsed" });
    } else {
      cells.push({ rowKey: RowId.rowKey(rowId), colId: column.id, value: parsed.value });
    }
  });
  return { path, cells, skipped };
}

/**
 * Writes the text of `event` to the cells that `placePaste` matches it to, and hands
 * `reportPasted` what it did. Does nothing when there is nothing to paste or nowhere to.
 * What a column fails with, and what `reportPasted` throws, goes to the `error` listeners.
 */
export function pasteFromClipboard(
  runtime: ReactGridRuntime,
  event: ClipboardEvent,
  reportPasted: ((placed: PlacedPaste) => void) | undefined,
): void {
  const placing = placePaste(runtime, rowsOfText(event.clipboardData.getData("text/plain")));
  if (!placing) return;
  event.preventDefault();
  placing
    .then((placed) => {
      if (placed.cells.length > 0) runtime.writeCells(placed.path, placed.cells);
      reportPasted?.(placed);
    })
    .catch(runtime.reportError);
}

/** The cells that a copy takes: some rows of the level at `path`, in listed order, in some of its columns. */
type CopiedCells = {
  readonly path: LevelPath;
  readonly rows: readonly LevelRow[];
  readonly columns: readonly ColumnSchema[];
};

/** The cells of the range, or the cursor's cell. In a grid of `interactionMode: "row"`, the selected rows of its level in every column. Null when there is nothing to copy. */
function copiedCellsOf(runtime: ReactGridRuntime): CopiedCells | null {
  if (runtime.interactionMode === "row") return selectedRowsOf(runtime);
  const range = runtime.read(topics.cellRange());
  const listedRows = range && runtime.read(topics.listedRows(range.path));
  if (!range || !listedRows) return null;
  const rows = ListedRows.between(listedRows, range.from, range.to);
  return { path: range.path, rows, columns: columnsOfRange(runtime, range) };
}

function selectedRowsOf(runtime: ReactGridRuntime): CopiedCells | null {
  const cursor = runtime.read(topics.cursor());
  if (cursor.at === "none") return null;
  const path = RowId.levelPath(cursor.rowId);
  const listedRows = runtime.read(topics.listedRows(path));
  const selected = runtime.read(topics.selectedRows()).filter((rowId) => RowId.levelPath(rowId) === path);
  const rows = selected.flatMap((rowId) => (listedRows && ListedRows.byId(listedRows, rowId)) ?? []);
  return rows.length > 0 ? { path, rows, columns: columnsOfLevel(runtime, path) } : null;
}

/**
 * Puts the text of `copiedCellsOf` on the clipboard. A lookup
 * column may have to load its labels first, so the text can come after the event.
 * Safari takes such text only when its promise is handed over during the event. A
 * browser that refuses the clipboard is told to the `error` listeners.
 *
 * `hasHeaders` puts a line with the names of the columns above it. False when there is
 * nothing to copy.
 */
export function copyCells(runtime: ReactGridRuntime, { hasHeaders }: { readonly hasHeaders: boolean }): boolean {
  const cells = copiedCellsOf(runtime);
  if (!cells) return false;
  writeToClipboard(textOfCopiedCells(cells, hasHeaders)).catch(runtime.reportError);
  return true;
}

async function writeToClipboard(text: Promise<string>): Promise<void> {
  const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
  await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

/** A column gives what its `copy` says, or the value. A group's heading gives its label in the column that shows it, the one with the expansion control. */
async function textOfCopiedCells({ path, rows, columns }: CopiedCells, hasHeaders: boolean): Promise<string> {
  const copies = await Promise.all(
    columns.map(async (column): Promise<ColumnCopy> => {
      const copy = (await column.copy?.({ path, column, rows })) ?? { getValue: (row) => row.values[column.id] };
      return {
        getValue: (row, rowIndex) =>
          row.kind === "group-header" && column.hasExpansionControl
            ? row.source.group?.label
            : copy.getValue(row, rowIndex),
      };
    }),
  );
  return textOfCells(copies, rows, hasHeaders ? columns.map(({ name }) => name) : undefined);
}

/** The columns from the first to the last of `range`, in the level's order. */
export function columnsOfRange(runtime: ReactGridRuntime, range: CellRange): readonly ColumnSchema[] {
  const columns = columnsOfLevel(runtime, range.path);
  return columns.slice(...columnPositionsOf(columns, range));
}

function columnsOfLevel(runtime: ReactGridRuntime, path: LevelPath): readonly ColumnSchema[] {
  return runtime.schema.levels[LevelPath.levelName(path)].columns;
}

/** Where the columns of `range` are among `columns`: the position of its first, and the one after its last. */
function columnPositionsOf(columns: readonly ColumnSchema[], range: CellRange): readonly [number, number] {
  const positionOf = (colId: ColId) => columns.findIndex(({ id }) => id === colId);
  return [positionOf(range.firstColId), positionOf(range.lastColId) + 1];
}
