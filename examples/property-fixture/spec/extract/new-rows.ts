// What the rules for new rows read beside the cells of `editing.ts`: the mounted
// rows that are not saved, and the list of failed saves below the grid. Rows are
// told apart by their Line item, which the actions never type the same twice.
import { extract, type State } from "@antithesishq/bombadil/browser";
import { BOX, CELL, orderKeyOf, ROW } from "./dom.ts";
import { cellTestIdOf } from "./keyboard.ts";

export type NewRowsDigest = {
  /** Each draft that is mounted, the blank one too. */
  mountedDrafts: { itemCell: string; status: string | null; hasCursor: boolean }[];
  /** The Line item of each failed save that has one, also of a row that is not mounted. */
  failedItems: string[];
  /** The cells that draw their own Retry and Cancel edit, by the `testId` of their `ClickTarget`: a click there may press either. */
  cellsWithButtons: string[];
};

export const newRows = extract(({ document }: State): NewRowsDigest => ({
  mountedDrafts: Array.from(document.querySelectorAll(`${BOX} ${ROW}[data-row-kind="draft"]`)).map((row) => ({
    itemCell: `${orderKeyOf(row)}/${row.getAttribute("data-row-key")}/item`,
    status: row.getAttribute("data-row-status"),
    hasCursor: row.querySelector('[data-cursor="true"]') !== null,
  })),
  failedItems: Array.from(document.querySelectorAll('[data-grid-part="failed-write"]')).flatMap((failed) => {
    const item = /Line item: ([^·]*?)(?: ·|Not saved|Couldn't|$)/.exec(failed.textContent)?.[1];
    return item === undefined ? [] : [item];
  }),
  cellsWithButtons: Array.from(document.querySelectorAll(`${BOX} ${CELL}:has(.write-actions)`)).map(cellTestIdOf),
}));
