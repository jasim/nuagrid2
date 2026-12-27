// Command types accepted by `transition` (`GridCommand`) and the refusal
// reasons returned when a command cannot run (`GridRefusal`).

import type { EditReport } from "../cursor";
import type { CellEditorStart, ColId, CommitTarget, DraftRow, LevelPath, RowId, RowKey } from "../shared";

/** Commands that hosts and renderers dispatch to `transition`. */
export type GridCommand =
  /**
   * Moves the cursor to a cell, to a whole row when `colId` is omitted, or to
   * `"none"` when `to` is `null`. The target row must be listed in a shown
   * level (one that a collapsed row hides is refused with `rowHidden`), and any open edit on another cell is committed first. `focus`
   * defaults to `"take"` (moves keyboard focus to the cursor target), and
   * `"keep"` leaves focus where it is unless focus was already on the cursor.
   * `scroll` defaults to `"reveal"` (scrolls the target into view), and
   * `"keep"` skips scrolling.
   */
  | {
      readonly do: "moveCursor";
      readonly to: { readonly rowId: RowId; readonly colId?: ColId } | null;
      readonly focus?: "take" | "keep";
      readonly scroll?: "reveal" | "keep";
    }
  /**
   * Handles a primary pointer press on a cell (dispatched by the renderer).
   * Moves the cursor to `(rowId, colId)` and requests keyboard focus there even
   * if the cursor is already on that cell, and skips scrolling because the cell
   * is already under the pointer. If an edit is open on another cell, that edit
   * is committed first, and if an edit is already open on this cell, the press
   * does nothing. Also, when `isDouble` is true, opens the cell editor if the
   * cell is editable and its column's `startsOn` includes `"doubleClick"`.
   */
  | { readonly do: "press"; readonly rowId: RowId; readonly colId: ColId; readonly isDouble: boolean }
  /**
   * Handles a keyboard event using `KeyboardEvent.key` (`key`) and modifier
   * flags (see `key-map.ts` for bindings). `pressedOn` identifies where
   * keyboard focus is: `"cursor"` for the cursor's cell or row, `"grid"` for
   * the outer grid container (only movement keys apply), or `"editor"` for an
   * open cell editor (only `Tab` and `Shift+Tab` apply, which commit the edit,
   * move the cursor, and open an editor on the next or previous cell if
   * editable). `pageRowCount` is how many rows are in view (at least 1), used by
   * Page Down and Page Up. When the grid handles the key, the reply includes
   * `isConsumed: true` so the renderer can call `preventDefault()`.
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
   * Opens a cell editor on `at`, or on the cursor's current cell when `at` is
   * omitted. If `at` is a different cell, moves the cursor to `at` first
   * (requesting focus and scrolling it into view) and commits any edit open on
   * another cell. If an edit is already open on the target cell, does nothing.
   * Also, this command ignores the column's `startsOn` list because `startsOn`
   * applies only to `press` and `pressKey` gestures.
   */
  | {
      readonly do: "openEdit";
      readonly at?: { readonly rowId: RowId; readonly colId: ColId };
      readonly start: CellEditorStart;
    }
  /**
   * Records the editor's latest `report` for `editId` without invalidating any
   * selector topics. `transition` writes this reported value if another command
   * or a row removal commits the edit later, and refuses the command with
   * `staleEdit` if `editId` is no longer open.
   */
  | { readonly do: "reportEditValue"; readonly editId: number; readonly report: EditReport }
  /**
   * Ends edit `editId` and writes `value` to its cell, or the last reported
   * value when `value` is `undefined`. Skips writing if the final value matches
   * the cell's value when the edit opened (via `Object.is`). If `then` is set
   * to a direction other than `"stay"`, moves the cursor in that direction
   * afterward.
   */
  | { readonly do: "commitEdit"; readonly editId: number; readonly value?: unknown; readonly then?: CommitTarget }
  /** Ends edit `editId` without writing to the cell (refused with `staleEdit` if `editId` is not open). */
  | { readonly do: "cancelEdit"; readonly editId: number }
  /**
   * Expands or collapses detail levels under `rowId`. Expanding opens detail
   * levels when `rowId`'s level is shown and starts fetches for stale levels
   * that become shown. Collapsing leaves already-open detail levels open in a
   * hidden state (preserving their loaded rows and in-flight fetches without
   * starting new fetches until shown again) and moves the cursor up to `rowId`
   * if the cursor was inside a hidden descendant.
   */
  | { readonly do: "setDetailsExpanded"; readonly rowId: RowId; readonly isExpanded: boolean }
  /**
   * Expands or collapses every row in `path` (including rows loaded later),
   * leaving descendant levels' own expansion settings unchanged. When `path` is
   * `null`, applies `areExpanded` to every row of every level. Any later
   * `setDetailsExpanded` call on a single row overrides this setting.
   */
  | { readonly do: "setAllDetailsExpanded"; readonly path: LevelPath | null; readonly areExpanded: boolean }
  /**
   * Expands or collapses the rows under `rowId` in its own level: the deeper rows
   * that follow it (`RowNode.depth`). Collapsing hides them, with the detail
   * levels under them, which stay open and are not fetched while they are hidden,
   * and moves the cursor to `rowId`, or to the row that hides it, if the cursor's
   * row goes. `rowId` need not be listed itself. A row with no rows under it is
   * refused with `notExpandable`.
   */
  | { readonly do: "setRowExpanded"; readonly rowId: RowId; readonly isExpanded: boolean }
  /**
   * Expands or collapses the rows under every row in `path` (including rows
   * loaded later), or in every level when `path` is `null`, and leaves the detail
   * levels as they are. Any later `setRowExpanded` call on a single row overrides
   * this setting.
   */
  | { readonly do: "setAllRowsExpanded"; readonly path: LevelPath | null; readonly areExpanded: boolean }
  /**
   * Marks the open level at `path` as stale so the grid fetches its rows again
   * immediately if the level is shown, or once the level becomes shown. If a
   * fetch is already in flight, it finishes first and a new fetch runs after
   * it, and existing rows stay listed until new rows arrive. If `path` is
   * not open, the command is refused with `noSuchLevel`.
   */
  | { readonly do: "refetchWhenShown"; readonly path: LevelPath }
  /**
   * Starts a fetch for `path` immediately, even if the level is hidden or not
   * yet open, replacing any fetch already in flight for `path`. The reply
   * returns a `promiseId` that resolves via a `promiseEnded` notice with
   * `"ready"` once freshly fetched rows arrive, `"error"` if the fetch fails,
   * or `"disposed"` if the level closes or the grid is disposed first.
   *
   * If `path` is not open yet, its parent level must already be open and list
   * an expandable master row (that row stays collapsed, so the prefetched rows
   * appear when it expands later). Otherwise the command is refused with
   * `noSuchLevel`, `noSuchRow`, or `notExpandable` and starts no fetch.
   */
  | { readonly do: "refetchImmediate"; readonly path: LevelPath }
  /**
   * Writes new cell values to rows of the open level at `path`, listed or hidden. The new
   * values appear immediately as pending writes, and the shell runs sequential
   * `commit` effects (one row at a time) to save them to the data source. If
   * the same cell is written again before its write is sent, only the latest
   * value is committed. If a commit fails, the pending write stays on the cell
   * until it is retried, cancelled, or overwritten.
   *
   * `path` can be hidden, and target columns do not need an editor configured.
   * Validation is all-or-nothing, so if any entry in `cells` is invalid, the
   * entire command is refused and no cells are written.
   *
   * A cell of a new row changes that row's own values, which are sent as one
   * when the row is. A cell of the level's entry row makes it a new row, and the
   * level lists another entry row below it.
   */
  | {
      readonly do: "writeCells";
      readonly path: LevelPath;
      readonly cells: readonly { readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown }[];
    }
  /**
   * Adds a new row with `values` (none if unset) below the rows of the open level
   * at `path`, after its other new rows. The reply has its `rowId`. The row is
   * not sent until `submitDraft`, or until the cursor leaves it after a cell of it
   * was written. A value need not be of a column of the level: it is sent with
   * the others. The level must be one whose schema has `canCreateDrafts` and that
   * the data source can write, otherwise the command is refused with `notWritable`.
   */
  | { readonly do: "addDraft"; readonly path: LevelPath; readonly values?: DraftRow["values"] }
  /**
   * Sends the new row `rowKey` of the open level at `path` to be saved: one that
   * was not sent yet, whether or not a cell of it was written, or one whose save
   * failed. It is read-only until the data source answers, and an edit open in it
   * is committed first. The reply returns a `promiseId` that resolves via a
   * `promiseEnded` notice with a `WriteOutcome`. A saved row is another row to the
   * grid: it has the key that the data source gave it, and the id that goes with it.
   */
  | { readonly do: "submitDraft"; readonly path: LevelPath; readonly rowKey: RowKey }
  /**
   * Removes the rows `rowKeys` of the open level at `path`. A new row that is not
   * being saved is dropped at once. Any other row stays listed, read-only, until
   * the data source has removed it, and if it refuses, the row is as it was, but
   * for its cells whose save had failed: those writes are dropped when the remove
   * is asked for, and the cells show their saved values. An edit open in a row that
   * is removed is cancelled. The reply returns
   * `promiseIds`, one for each row in the order given, with a row named twice
   * counted once: each resolves via a `promiseEnded` notice with a `WriteOutcome`,
   * which is `"cancelled"` for a new row that was dropped.
   *
   * Validation is all-or-nothing, as for `writeCells`.
   */
  | { readonly do: "removeRows"; readonly path: LevelPath; readonly rowKeys: readonly RowKey[] }
  /**
   * Re-queues a failed write (`writeId` from the cell's write state or a
   * `WriteEvent`) at its original position in the write queue. Works even if
   * the write's level has closed or its row is no longer listed. An edit open in
   * the row that the write adds is committed first, and one open in the row that
   * it removes is cancelled.
   */
  | { readonly do: "retryWrite"; readonly path: LevelPath; readonly writeId: number }
  /**
   * Removes a failed or unsent pending write (`writeId`) so the cell reverts to
   * its saved row value. Works even if the write's level has closed or its row
   * is no longer listed, and is refused with `writeSent` if a commit for the
   * write is already in flight. When the write is a new row, the row goes, and an
   * edit open in it is cancelled.
   */
  | { readonly do: "cancelWrite"; readonly path: LevelPath; readonly writeId: number }
  /** Stops the grid, drops all open levels and loaded rows, cancels running effects, and refuses all later commands with `disposed`. */
  | { readonly do: "dispose" };

/** Reason returned in `GridReply` when `transition` refuses a command. */
export type GridRefusal =
  /** The target level is not open, or does not exist in the grid schema under its parent level. */
  | { readonly why: "noSuchLevel" }
  /** The target row's level has no such row. */
  | { readonly why: "noSuchRow" }
  /** The target level is open, but an ancestor row above it is collapsed. */
  | { readonly why: "levelHidden" }
  /** The target row is loaded in a shown level, but a collapsed row of that level hides it. `setRowExpanded` lists it again. */
  | { readonly why: "rowHidden" }
  /** The row's kind cannot hold the cursor (for example, a chrome row, or a summary row for a whole-row cursor). */
  | { readonly why: "cannotHoldCursor" }
  /** The target level does not define the requested column ID. */
  | { readonly why: "noSuchColumn" }
  /** The row's level defines no child levels, or the row's kind cannot expand detail levels. For `setRowExpanded`: no row is under it, or its kind cannot be expanded, such as a summary. */
  | { readonly why: "notExpandable" }
  /** The level is not in `writableLevelNames`, or takes no new rows, or the row is of a kind that cannot be written or removed (for example, a summary row), or is the entry row, which cannot be removed. */
  | { readonly why: "notWritable" }
  /** The row to submit is not a new row, or is an entry row in which nothing was written. */
  | { readonly why: "notADraft" }
  /** The row is being saved as a new row, or being removed, so until the data source answers it cannot be written, submitted or removed. */
  | { readonly why: "rowBeingSaved" }
  /** The cell cannot be edited because its column has no editor or the cell is not writable, or `openEdit` omitted `at` when the cursor was not on a cell. */
  | { readonly why: "notEditable" }
  /** The command referenced an `editId` that is no longer open. */
  | { readonly why: "staleEdit" }
  /** The command would commit the open edit, but the editor's last report is `"unparsed"`, so the edit stays open. */
  | { readonly why: "editUnparsed" }
  /** No pending write with `writeId` exists for `path` (it was already saved, cancelled, or replaced by a newer write). */
  | { readonly why: "noSuchWrite" }
  /** A commit for the write is already in flight, so the write cannot be cancelled. */
  | { readonly why: "writeSent" }
  /** The write is queued or currently committing (not failed), so it cannot be retried. */
  | { readonly why: "writeNotFailed" }
  /** The grid is already `"disposed"`, so it refuses all commands. */
  | { readonly why: "disposed" };
