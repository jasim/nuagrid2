// Bombadil browser properties for the cell editor: text that was typed is never
// lost, and text that is not saved is never shown as if it were.
import type { Formula } from "@antithesishq/bombadil";
import { editing, type EditingDigest } from "../extract/editing.ts";
import type { LastAction } from "../extract/last-action.ts";
import { KEY } from "../lib/keyboard-actions.ts";
import { afterEachAction as afterEach, isClickOnA, isKey, reached as reachedFrom } from "../lib/steps.ts";
import { REFUSED_WORD } from "../../src/orders-store.ts";

const page = () => editing.current as EditingDigest;

type Step = (before: EditingDigest, action: LastAction, after: EditingDigest) => boolean;
const afterEachAction = (holds: Step): Formula => afterEach(page, holds);
const reached = (isCase: Step): Formula => reachedFrom(page, isCase);

const withoutCommas = (text: string) => text.replace(/,/g, "");
/** Whether a cell that shows `shown` holds what `typed` says: `007` is shown as 7. */
const areSameCellValue = (typed: string, shown: string) =>
  typed === shown ||
  (typed.trim() !== "" && shown !== "" && Number(withoutCommas(typed)) === Number(withoutCommas(shown)));

const isUnparsed = (cell: string, text: string) => cell.endsWith("/qty") && Number.isNaN(Number(withoutCommas(text)));

const isTextOpen: Step = (before) => before.typedText !== null;

/**
 * Text in an editor is, after any action but Escape, still in that open editor,
 * or in its cell. There it is saved, or the cell is marked. Of a cell that is no
 * longer drawn only what was saved can be read; a collapse that takes the cell
 * away takes text with it that cannot be saved.
 */
export const typedTextIsNeverGone: Formula = afterEachAction((before, action, after) => {
  const { editedCell, typedText } = before;
  if (editedCell === null || typedText === null || isKey(action, KEY.Escape)) return true;
  if (after.editedCell === editedCell) return action.kind === "other" || after.typedText === typedText;
  const shown = after.mountedByCell[editedCell];
  const isSaved = areSameCellValue(typedText, after.savedByCell[editedCell] ?? "");
  if (shown === undefined) return isSaved || typedText.includes(REFUSED_WORD) || isUnparsed(editedCell, typedText);
  return areSameCellValue(typedText, shown.text) && (isSaved || shown.status !== "none");
});

/**
 * Escape pressed in the editor ends the edit, and the cell shows what it did. An
 * editor whose text cannot be parsed stays open when focus goes to a control
 * outside the grid, and Escape there is not the grid's.
 */
const isEscapeInEditor: Step = (before, action) => before.isEditorFocused && isKey(action, KEY.Escape);
export const escapeEndsTheEdit: Formula = afterEachAction((before, action, after) => {
  if (!isEscapeInEditor(before, action, after)) return true;
  const cell = before.editedCell!;
  return after.editedCell === null && after.mountedByCell[cell]?.text === before.mountedByCell[cell]?.text;
});

export const reachEscapeInEditor: Formula = reached(isEscapeInEditor);
export const reachTabFromText: Formula = reached(
  (before, action, after) => isTextOpen(before, action, after) && isKey(action, KEY.Tab),
);
export const reachClickAwayFromText: Formula = reached(
  (before, action, after) => isTextOpen(before, action, after) && isClickOnA(action, "cell"),
);
export const reachRefusedText: Formula = reached((_before, _action, after) =>
  Object.values(after.mountedByCell).some(({ status }) => status === "refused"),
);
