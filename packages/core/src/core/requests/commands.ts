// Command types accepted by `transition` (`GridCommand`) and the refusal
// reasons returned when a command cannot run (`GridRefusal`).

import type { EditReport } from "../cursor";
import type { CellEditorStart, ColId, CommitTarget, LevelPath, RowId, RowKey } from "../shared";

/** Commands that hosts and renderers dispatch to `transition`. */
export type GridCommand =
  /**
   * Moves the cursor to a cell, to a whole row when `colId` is omitted, or to
   * `"none"` when `to` is `null`. The target row must be listed in a shown
   * level, and any open edit on another cell is committed first. `focus`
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
   * editable). `pageRowCount` is the visible row count (at least 1) used by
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
   * Marks the open level at `path` as stale so the grid fetches its rows again
   * immediately if the level is shown, or once the level becomes shown. If a
   * fetch is already in flight, it finishes first and a new fetch runs after
   * it, and existing rows stay displayed until new rows arrive. If `path` is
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
   * Writes new cell values to listed rows in the open level at `path`. The new
   * values appear immediately as pending writes, and the shell runs sequential
   * `commit` effects (one row at a time) to save them to the data source. If
   * the same cell is written again before its write is sent, only the latest
   * value is committed. If a commit fails, the pending write stays on the cell
   * until it is retried, cancelled, or overwritten.
   *
   * `path` can be hidden, and target columns do not need an editor configured.
   * Validation is all-or-nothing, so if any entry in `cells` is invalid, the
   * entire command is refused and no cells are written.
   */
  | {
      readonly do: "writeCells";
      readonly path: LevelPath;
      readonly cells: readonly { readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown }[];
    }
  /**
   * Re-queues a failed write (`writeId` from the cell's write state or a
   * `WriteEvent`) at its original position in the write queue. Works even if
   * the write's level has closed or its row is no longer listed.
   */
  | { readonly do: "retryWrite"; readonly path: LevelPath; readonly writeId: number }
  /**
   * Removes a failed or unsent pending write (`writeId`) so the cell reverts to
   * its saved row value. Works even if the write's level has closed or its row
   * is no longer listed, and is refused with `writeSent` if a commit for the
   * write is already in flight.
   */
  | { readonly do: "cancelWrite"; readonly path: LevelPath; readonly writeId: number }
  /** Stops the grid, drops all open levels and loaded rows, cancels running effects, and refuses all later commands with `disposed`. */
  | { readonly do: "dispose" };

/** Reason returned in `GridReply` when `transition` refuses a command. */
export type GridRefusal =
  /** The target level is not open, or does not exist in the grid schema under its parent level. */
  | { readonly why: "noSuchLevel" }
  /** The target row is not listed in its level. */
  | { readonly why: "noSuchRow" }
  /** The target level is open, but an ancestor row above it is collapsed. */
  | { readonly why: "levelHidden" }
  /** The row's kind cannot hold the cursor (for example, a chrome row, or a summary row for a whole-row cursor). */
  | { readonly why: "cannotHoldCursor" }
  /** The target level does not define the requested column ID. */
  | { readonly why: "noSuchColumn" }
  /** The row's level defines no child levels, or the row's kind cannot expand detail levels. */
  | { readonly why: "notExpandable" }
  /** The level is not in `writableLevelNames`, or the row's kind cannot be written (for example, a computed record or summary row). */
  | { readonly why: "notWritable" }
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
