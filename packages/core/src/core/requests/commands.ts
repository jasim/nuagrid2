// What a host may ask of the grid, and why the grid may refuse it.

import type { EditReport } from "../cursor";
import type { CellEditorStart, ColId, CommitTarget, LevelPath, RowId, RowKey } from "../shared";

export type GridCommand =
  /**
   * Put the cursor on a cell, on the whole row when `colId` is left out, or
   * nowhere with null. The row must be listed in a level that is shown. The
   * cursor's cell takes keyboard focus, and is scrolled into view unless
   * `scroll` is "keep". With `focus` "keep", focus stays with the cursor if it
   * was on the cursor's cell, and otherwise stays where it is.
   */
  | {
      readonly do: "moveCursor";
      readonly to: { readonly rowId: RowId; readonly colId?: ColId } | null;
      readonly focus?: "take" | "keep";
      readonly scroll?: "reveal" | "keep";
    }
  /**
   * The renderer's: the primary pointer button went down on a cell. The
   * cursor goes there and its cell takes focus, also when the cursor is
   * there already; nothing scrolls, since the cell is under the pointer.
   * With `isDouble`, the second press of a double one, the cell's editor opens
   * if the cell can be edited and its column starts on a double click. A press
   * on the cell being edited does nothing.
   */
  | { readonly do: "press"; readonly rowId: RowId; readonly colId: ColId; readonly isDouble: boolean }
  /**
   * Dispatches a keyboard event to the grid. `key` is the browser's
   * `KeyboardEvent.key` value. `pressedOn` is `"cursor"` when focus is on the
   * cursor's cell or row, or `"grid"` when focus is on the outer grid
   * container (where only movement keys apply), or `"editor"` when it is in
   * the open editor (where only Tab and Shift+Tab apply: they save the edit
   * and open the next or previous cell's editor). See `key-map.ts` for bindings.
   * The reply includes `isConsumed: true` if the grid handled the key.
   * `pageRowCount` is the number of rows in view (at least 1),
   * used only for Page Down and Page Up.
   */
  | {
      readonly do: "pressKey";
      readonly key: string;
      readonly pressedOn: "cursor" | "grid" | "editor";
      readonly hasShift: boolean;
      readonly hasControl: boolean;
      readonly hasAlt: boolean;
      readonly hasMeta: boolean;
      readonly pageRowCount: number;
    }
  /**
   * Open an editor on the cell `at`, or on the cursor's cell when it is left
   * out: the cursor goes to `at` as for `moveCursor`. An editor open elsewhere
   * is saved first, and one open on that cell stays as it is. What the column's
   * `startsOn` lists is not asked: that is for the user's keys and presses.
   */
  | {
      readonly do: "openEdit";
      readonly at?: { readonly rowId: RowId; readonly colId: ColId };
      readonly start: CellEditorStart;
    }
  /** What the editor of the edit `editId` holds now. It is kept, to be written if the edit is saved by something else than its editor. No view shows it. */
  | { readonly do: "reportEditValue"; readonly editId: number; readonly report: EditReport }
  /**
   * End the edit `editId`, and write `value` to its cell, or what was last
   * reported when `value` is undefined. A value that is the one the cell showed
   * when the edit opened is not written. The cursor then goes as `then` says,
   * and stays when that is left out.
   */
  | { readonly do: "commitEdit"; readonly editId: number; readonly value?: unknown; readonly then?: CommitTarget }
  /** End the edit `editId` and write nothing. */
  | { readonly do: "cancelEdit"; readonly editId: number }
  /** Show or hide the detail levels under a row. Hidden levels keep their rows and the fetches that are out for them, and ask for nothing more until they are shown again. */
  | { readonly do: "setDetailsExpanded"; readonly rowId: RowId; readonly isExpanded: boolean }
  /**
   * Expand or collapse every row of the level at `path`, those it lists later
   * included, but not the rows of the levels under them; with null, every row
   * of every level. A row set one at a time since then keeps what it was set to.
   */
  | { readonly do: "setAllDetailsExpanded"; readonly path: LevelPath | null; readonly areExpanded: boolean }
  /**
   * The rows of the level at `path` are out of date, or a fetch of them failed:
   * fetch them again now if the level is shown, and otherwise once it is. A
   * fetch that is out is left to finish, and one more follows it. The rows the
   * level has stay until the new ones come. A level that was never opened has
   * no rows to be out of date, and is refused with `noSuchLevel`.
   */
  | { readonly do: "refetchWhenShown"; readonly path: LevelPath }
  /**
   * Fetch the rows of the level at `path` now, also while it is hidden. The
   * reply's `promiseId` names what a host can wait for: a `promiseEnded` notice
   * says when rows read after this command have come ("ready"), when that
   * failed ("error"), or that the level closed or the grid ended first
   * ("disposed"). It takes the place of a fetch that is out.
   *
   * The level's row need never have been expanded: it stays collapsed, and its
   * rows are there once it is expanded. But the grid must know the row. The
   * command is refused, and nothing is fetched, with `noSuchLevel` when the level
   * above was never opened itself or the schema has no such level under it, and
   * with `noSuchRow` when the level above does not list the row.
   */
  | { readonly do: "refetchImmediate"; readonly path: LevelPath }
  /**
   * Write cells of rows the level at `path` lists. The rows show the new values
   * at once, and the data source is asked to save them: a `commit` for each row,
   * one after another. A cell written again before its write was sent is saved
   * once, with the last value. A write whose save fails stays in its cell until
   * it is retried or cancelled, or the cell is written again.
   *
   * The level may be hidden, and the column need not have an editor. One cell
   * that cannot be written refuses the command, and then none is.
   */
  | {
      readonly do: "writeCells";
      readonly path: LevelPath;
      readonly cells: readonly { readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown }[];
    }
  /**
   * Save a failed write again: `writeId` is the one its cell and the events name.
   * It is sent at its old place in the order. The write's level need not be
   * open, nor its row be listed.
   */
  | { readonly do: "retryWrite"; readonly path: LevelPath; readonly writeId: number }
  /** Take back a write that failed or still waits to be sent: its cell shows the row's own value again. The level need not be open, nor the row be listed. */
  | { readonly do: "cancelWrite"; readonly path: LevelPath; readonly writeId: number }
  /** End the grid. It lets go of its rows, and refuses every later command. */
  | { readonly do: "dispose" };

/** Why a command did not apply. */
export type GridRefusal =
  | { readonly why: "noSuchLevel" }
  | { readonly why: "noSuchRow" }
  /** The row's level is open, but a row above it is collapsed. */
  | { readonly why: "levelHidden" }
  /** The row's kind does not take the cursor: a chrome row, or a summary row for a cursor on the whole row. */
  | { readonly why: "cannotHoldCursor" }
  /** The row's level has no such column. */
  | { readonly why: "noSuchColumn" }
  /** The row has no detail levels to show. */
  | { readonly why: "notExpandable" }
  /** The data source cannot save the level's rows, or the row is of a kind that is not edited: a computed record or a summary. */
  | { readonly why: "notWritable" }
  /** The user cannot edit the cell: its column has no editor, or it is not writable. Or no cell was named, and the cursor is on none. */
  | { readonly why: "notEditable" }
  /** The edit has ended. */
  | { readonly why: "staleEdit" }
  /** The command would save the open edit, whose editor holds text that the column cannot parse. The edit stays open. */
  | { readonly why: "editUnparsed" }
  /** The level has no such write: it was saved, cancelled, or replaced by a newer one to its cell. */
  | { readonly why: "noSuchWrite" }
  /** The write is with the data source, so it cannot be taken back. */
  | { readonly why: "writeSent" }
  /** The write waits to be saved or is being saved, so there is nothing to retry. */
  | { readonly why: "writeNotFailed" }
  | { readonly why: "disposed" };
