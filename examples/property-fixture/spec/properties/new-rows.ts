// Bombadil browser properties for new rows: what was typed into one is never
// lost, and a row that is not saved never looks as if it were.
import type { Formula } from "@antithesishq/bombadil";
import { editing, type EditingDigest } from "../extract/editing.ts";
import type { LastAction } from "../extract/last-action.ts";
import { newRows, type NewRowsDigest } from "../extract/new-rows.ts";
import { KEY } from "../lib/keyboard-actions.ts";
import { afterEachAction as afterEach, isClickOnA, isKey, reached as reachedFrom } from "../lib/steps.ts";

type Digest = EditingDigest & NewRowsDigest;
const page = (): Digest => ({ ...(editing.current as EditingDigest), ...(newRows.current as NewRowsDigest) });

type Step = (before: Digest, action: LastAction, after: Digest) => boolean;
const afterEachAction = (holds: Step): Formula => afterEach(page, holds);
const reached = (isCase: Step): Formula => reachedFrom(page, isCase);

const isItemCell = (cell: string | null) => cell !== null && cell.endsWith("/item");
const typedItem = ({ editedCell, typedText }: Digest) => (isItemCell(editedCell) ? typedText || null : null);

/** The Line items of the mounted drafts, but for one whose editor is open, which may be about to become another. */
const mountedDraftItems = ({ mountedDrafts, mountedByCell, editedCell }: Digest): string[] =>
  mountedDrafts
    .flatMap(({ itemCell }) => (itemCell === editedCell ? [] : [mountedByCell[itemCell]!.text]))
    .filter(Boolean);
/** What an open editor may be about to replace. */
const itemBehindEditor = ({ mountedByCell, editedCell }: Digest) =>
  editedCell === null ? null : mountedByCell[editedCell]?.text;

const isSaved = ({ savedByCell }: Digest, item: string) =>
  Object.entries(savedByCell).some(([cell, saved]) => isItemCell(cell) && saved === item);
/** Whether `item` is in a saved row, a row drawn as new, the list of failed saves, or an open editor. */
const isKept = (digest: Digest, item: string) =>
  isSaved(digest, item) ||
  mountedDraftItems(digest).includes(item) ||
  digest.failedItems.includes(item) ||
  digest.typedText === item;

/**
 * Text in an editor is still somewhere after any action but Escape, and so is
 * the text of each row that is not saved, whatever is done to it but an edit of
 * that same cell. The run never presses Cancel edit.
 */
export const typedTextIsNeverGone: Formula = afterEachAction((before, action, after) => {
  const typed = typedItem(before);
  const isTypedKept =
    typed === null ||
    isKey(action, KEY.Escape) ||
    (action.kind === "other" && after.editedCell === before.editedCell) ||
    isKept(after, typed);
  const unsaved = [...mountedDraftItems(before), ...before.failedItems].filter(
    (item) => item !== itemBehindEditor(before),
  );
  return isTypedKept && unsaved.every((item) => isKept(after, item));
});

/** A new row with text in it that the cursor has left is being saved, or is marked. */
export const newRowThatWasLeftIsMarked: Formula = afterEachAction((_before, _action, after) =>
  after.mountedDrafts.every(
    ({ itemCell, status, hasCursor }) => hasCursor || status !== null || after.mountedByCell[itemCell]!.text === "",
  ),
);

const isNewRowTyped: Step = (before) =>
  typedItem(before) !== null && before.mountedDrafts.some(({ itemCell }) => itemCell === before.editedCell);

export const reachNewRowSaved: Formula = reached((before, _action, after) =>
  mountedDraftItems(before).some((item) => !isSaved(before, item) && isSaved(after, item)),
);
export const reachNewRowRefused: Formula = reached((_before, _action, after) =>
  after.mountedDrafts.some(({ status }) => status === "refused"),
);
export const reachLevelGoneFromTypedRow: Formula = reached(
  (before, action, after) => isNewRowTyped(before, action, after) && isClickOnA(action, "chevron"),
);
export const reachRetry: Formula = reached((_before, action) => isClickOnA(action, "save-retry"));
