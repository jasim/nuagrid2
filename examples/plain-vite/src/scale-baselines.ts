// The scale page's baselines: the same rows drawn without React or the grid, for what the
// browser alone costs. What the grid costs beyond them is the grid's to win back.

import { type GridSchema, type RowNode } from "@nuagrid2/core/react";

/** What the page measures of a drawing, whoever drew it. */
export type MountedRows = {
  /** Shows `text` in the second cell of the first row of the level the page writes to. */
  readonly write: (text: string) => void;
};

/** A plain table with one text in each cell, and a table in a table for a nested level: the least a browser can be asked to draw. */
export function tableHtml(rows: readonly RowNode[], schema: GridSchema, levelName = schema.rootLevelName): string {
  const { columns } = schema.levels[levelName];
  const headers = columns.map(({ name }) => `<th>${name}</th>`).join("");
  const body = rows.map(({ values, childLevels = {} }) => {
    const cells = columns.map(({ id }) => `<td tabindex="-1">${String(values[id])}</td>`).join("");
    const details = Object.entries(childLevels).map(
      ([childName, childRows]) =>
        `<tr><td colspan="${columns.length}">${tableHtml(childRows as readonly RowNode[], schema, childName)}</td></tr>`,
    );
    return `<tr data-baseline="row">${cells}</tr>${details.join("")}`;
  });
  return `<table class="baseline" style="min-width: ${columns.length * 130}px"><thead><tr>${headers}</tr></thead><tbody>${body.join("")}</tbody></table>`;
}

/**
 * Puts `html` in `box`, and gives its rows a cursor that the arrow keys move, as the grid's does.
 * `writtenRowIndex` is the place, among all rows, of the one that is written to.
 */
export function mountHtml(box: HTMLElement, html: string, writtenRowIndex: number): MountedRows {
  box.innerHTML = html;
  const rows = [...box.querySelectorAll<HTMLElement>("[data-baseline=row], [data-grid-part=row]")];
  let row = -1;
  let column = 0;
  box.tabIndex = 0;
  box.addEventListener("keydown", ({ key }) => {
    (rows[row]?.children[column] as HTMLElement | undefined)?.removeAttribute("data-cursor");
    if (key === "ArrowDown") row = Math.min(row + 1, rows.length - 1);
    if (key === "ArrowRight") column = Math.min(column + 1, rows[row].children.length - 1);
    const cell = rows[row].children[column] as HTMLElement;
    cell.setAttribute("data-cursor", "true");
    cell.focus();
  });
  const cell = rows[writtenRowIndex].children[1];
  const textNode = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode()!;
  return { write: (text) => void (textNode.nodeValue = text) };
}
