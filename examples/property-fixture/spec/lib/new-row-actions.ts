// How the user makes a row: opens the blank one, types into it, and leaves the
// cell, the row or the level. Some rows the store refuses, and those are edited
// and tried again.
import { actions, weighted, type ActionTemplate } from "@antithesishq/bombadil/browser";
import { REFUSED_WORD } from "../../src/refused-word.ts";
import { editing, type EditingDigest } from "../extract/editing.ts";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import { newRows, type NewRowsDigest } from "../extract/new-rows.ts";
import { wait } from "./actions.ts";
import { buttonClicks, cancel, chevronClicks, doubleClick, leaveByKey, move, openByKey } from "./editing-actions.ts";
import { click, refetchClicks } from "./keyboard-actions.ts";

const page = () => keyboard.current as KeyboardDigest;
const edited = () => editing.current as EditingDigest;

const openNewRow = actions(() =>
  edited().editedCell === null
    ? page()
        .cells.filter(({ testId }) => testId.includes("nuagrid2:draft") && testId.endsWith(":item"))
        .map(doubleClick)
    : [],
);
const typeText = (regexp: string): ActionTemplate => ({ TypeText: { text: { Regexp: regexp } } });
/** Letters by chance into a Line item, so that a text is that row's alone. */
const textTyping = actions(() => {
  if (!edited().isEditorFocused) return [];
  if (edited().editedCell!.endsWith("/item")) return [typeText("[a-z]{6}"), typeText(`${REFUSED_WORD}[a-z]{4}`)];
  return edited().editedCell!.endsWith("/qty") ? [typeText("7")] : [];
});
/** On the chevron of an order with a row that is not saved, so that its level goes. */
const chevronAboveNewRow = actions(() => {
  const { mountedDrafts } = newRows.current as NewRowsDigest;
  const orderKeys = mountedDrafts.filter(({ hasCursor }) => hasCursor).map(({ itemCell }) => itemCell.split("/")[0]);
  return page()
    .chevrons.filter(({ testId }) => orderKeys.includes(testId.slice("chevron:".length)))
    .map(click);
});
/** Not on a cell with buttons of its own, where a click could press Cancel edit, which is meant to drop the text. */
const cellClicks = actions(() => {
  const { cellsWithButtons } = newRows.current as NewRowsDigest;
  return page()
    .cells.filter(({ testId }) => !cellsWithButtons.includes(testId))
    .map(click);
});
const retryClicks = actions(() => page().saveRetries.map(click));

export const newRowActions = weighted([
  [24, openNewRow],
  [10, openByKey],
  [40, textTyping],
  [16, leaveByKey],
  [3, cancel],
  [12, move],
  [8, cellClicks],
  [6, chevronClicks],
  [5, chevronAboveNewRow],
  [5, retryClicks],
  [4, buttonClicks],
  [3, refetchClicks],
  [1, wait],
]);
