// What the editing rules read: the open editor and its text, what each cell
// shows, and what the store was given to save. Only of the columns that show
// what was typed into them just as it is.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type {} from "../../src/fixture.ts";
import { BOX, CELL, orderKeyOf, ROW } from "./dom.ts";

/** Names a cell in both the page and the store: its order, its line if it is one, and its column. */
type CellName = string;

export type EditingDigest = {
  /** The cell whose editor is open, in any column. */
  editedCell: CellName | null;
  /** The text in that editor, in one of the columns read here. */
  typedText: string | null;
  isEditorFocused: boolean;
  mountedByCell: Record<CellName, { text: string; status: string }>;
  savedByCell: Record<CellName, string>;
};

const PLAIN_COLUMNS: Record<string, string[]> = { orders: ["customer"], lines: ["item", "qty"] };

const nameOf = (orderKey: string, lineKey: string | null, colId: string): CellName =>
  [orderKey, ...(lineKey === null ? [] : [lineKey]), colId].join("/");

function mountedCellNameOf(cell: Element): CellName {
  const row = cell.closest(ROW)!;
  const isLine = row.closest('[data-grid-level="lines"]') !== null;
  return nameOf(orderKeyOf(row), isLine ? row.getAttribute("data-row-key") : null, cell.getAttribute("data-col-id")!);
}

export const editing = extract(({ document, window }: State): EditingDigest => {
  const plainCells = Array.from(document.querySelectorAll(`${BOX} ${CELL}`)).filter((cell) =>
    Object.values(PLAIN_COLUMNS).flat().includes(cell.getAttribute("data-col-id")!),
  );
  // A cell holds its text itself, except while its editor is open: the text is then in a cell-content box beside the editor.
  const textOf = (cell: Element) =>
    (cell.querySelector(".failed-cell__value") ?? cell.querySelector('[data-grid-part="cell-content"]') ?? cell)
      .textContent;
  const edited = document.querySelector(`${BOX} ${CELL}[data-editing="true"]`);
  const input = edited?.querySelector<HTMLInputElement>('[data-grid-part="editor-input"]');

  const savedByCell: Record<CellName, string> = {};
  for (const { rowKey, values, childLevels } of window.fixture.store.orders()) {
    for (const colId of PLAIN_COLUMNS.orders) savedByCell[nameOf(rowKey, null, colId)] = String(values[colId] ?? "");
    for (const line of (childLevels?.lines ?? []) as readonly { rowKey: string; values: Record<string, unknown> }[])
      for (const colId of PLAIN_COLUMNS.lines)
        savedByCell[nameOf(rowKey, line.rowKey, colId)] = String(line.values[colId] ?? "");
  }

  return {
    editedCell: edited ? mountedCellNameOf(edited) : null,
    typedText: edited && input && plainCells.includes(edited) ? input.value : null,
    isEditorFocused: edited?.contains(document.activeElement) ?? false,
    mountedByCell: Object.fromEntries(
      plainCells.map((cell) => [
        mountedCellNameOf(cell),
        { text: textOf(cell), status: cell.getAttribute("data-cell-status") ?? "" },
      ]),
    ),
    savedByCell,
  };
});
