// Command types accepted by `transition` (`GridCommand`) and the refusal
// reasons returned when a command cannot run (`GridRefusal`).

import type { EditReport } from "../cursor";
import type { MountedRange } from "../open-levels";
import type {
  CellEditorStart,
  ColId,
  CommitTarget,
  DraftRow,
  LevelPath,
  PageRequest,
  Query,
  RowId,
  RowKey,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/** Commands that hosts and renderers dispatch to `transition`. */
export type GridCommand =
  /**
   * Moves the cursor to a cell, to a whole row when `colId` is omitted, or to
   * `"none"` when `to` is `null`. The target row must be listed in a shown
   * level (a row hidden by a collapsed row is refused with `rowHidden`), and
   * any open edit on another cell is committed first. `focus` defaults to
   * `"take"` (moves keyboard focus to the cursor target), while `"keep"` leaves
   * focus where it is unless focus was already on the cursor. `scroll` defaults
   * to `"reveal"` (scrolls the target into view), while `"keep"` skips scrolling.
   */
  | {
      readonly do: "moveCursor";
      readonly to: { readonly rowId: RowId; readonly colId?: ColId } | null;
      readonly focus?: "take" | "keep";
      readonly scroll?: "reveal" | "keep";
    }
  /**
   * Moves the cursor to the row `rowId`, which need not be loaded, listed or in an
   * open level. Expands the rows above it, and waits for the first rows of each
   * level on the way, which opens and fetches them. Without
   * `colId` the column is the one that the cursor was last on in that level, as for a
   * move by key. `focus` and `scroll` are as for `moveCursor`. Commits any open edit
   * first. A grid of `interactionMode: "row"` ignores `colId`.
   *
   * The reply has a `promiseId` that ends with a `FocusRowOutcome`. The grid looks
   * only among the rows that it loads on the way: it turns no page and clears no
   * filter. Refused with `noSuchLevel` if the schema has no such level, and with
   * `noSuchColumn` if that level has no such column.
   */
  | {
      readonly do: "focusRow";
      readonly rowId: RowId;
      readonly colId?: ColId;
      readonly focus?: "take" | "keep";
      readonly scroll?: "reveal" | "keep";
    }
  /** Ends the `focusRow` that waits for rows, if one does. The cursor stays where it is. */
  | { readonly do: "cancelFocusRow" }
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
   * editable). `pageRowCount` is how many rows Page Down and Page Up go by (at
   * least 1): those beside the cursor's row that fit in one view. When the grid
   * handles the key, the reply includes `isConsumed: true` so the renderer can
   * call `preventDefault()`.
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
   * Moves the cursor to the cell `(rowId, colId)` and highlights the range from
   * the cell the range began at, or from the cursor's cell when there is no range
   * yet. Requests DOM focus without scrolling, and commits any edit open on another
   * cell. Refused with `noRangeStart` when the cursor is not on a cell of the same
   * level, and with `selectsOneCell` in a grid of `cellSelection: "single"`.
   */
  | { readonly do: "extendRange"; readonly rowId: RowId; readonly colId: ColId }
  /**
   * Opens a cell editor on `at`, or on the cursor's current cell when `at` is
   * omitted. If `at` is a different cell, moves the cursor to `at` first
   * (requesting focus and scrolling it into view) and commits any edit open on
   * another cell. If an edit is already open on the target cell, does nothing.
   * Also, this command ignores the column's `startsOn` list because `startsOn`
   * applies only to `press` and `pressKey` gestures.
   *
   * The `typedSeed` of `start` is not shown in the editor of a `date`, `select`,
   * `lookupValue` or `foreignKey` column. There the browser types the character
   * (`CellEditBehavior.isOpeningKeyLeftToBrowser`), and a command has no key for
   * it to type.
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
   * the cell's value when the edit opened (via `Object.is`). A `value` says that
   * the editor itself saved, so the other editable cells of a range of one column
   * get it as well. If `then` is set to a direction other than `"stay"`, moves the
   * cursor in that direction afterward.
   */
  | { readonly do: "commitEdit"; readonly editId: number; readonly value?: unknown; readonly then?: CommitTarget }
  /** Ends edit `editId` without writing to the cell (refused with `staleEdit` if `editId` is not open). */
  | { readonly do: "cancelEdit"; readonly editId: number }
  /**
   * Expands or collapses detail levels under `rowId`. Expanding opens detail
   * levels when `rowId`'s level is shown and starts fetches for stale levels
   * that become shown (in a grid of `mountedRows: "reported"`, once `rowId` is
   * mounted). Collapsing leaves already-open detail levels open in a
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
   * Expands or collapses the deeper outline rows under `rowId` in its own
   * level (`RowNode.depth`). Collapsing hides those rows along with any detail
   * levels under them (which stay open without fetching while hidden) and moves
   * the cursor to `rowId` (or to the outermost collapsed ancestor) if the
   * cursor would be hidden. `rowId` does not need to be listed itself. Refused
   * with `notExpandable` if `rowId` has no deeper rows under it or has a
   * non-expandable row kind.
   */
  | { readonly do: "setRowExpanded"; readonly rowId: RowId; readonly isExpanded: boolean }
  /**
   * Expands or collapses outline rows under every row in `path` (including
   * rows loaded later), or in every level when `path` is `null`, while leaving
   * detail levels unchanged. Any later `setRowExpanded` call on a single row
   * overrides this setting.
   */
  | { readonly do: "setAllRowsExpanded"; readonly path: LevelPath | null; readonly areExpanded: boolean }
  /**
   * Marks the open level at `path` stale so the grid fetches its rows again
   * immediately if the level is shown, or once the level becomes shown (in a
   * grid of `mountedRows: "reported"`, once its master rows are mounted). If a
   * fetch is already in flight, that fetch finishes first and a new fetch runs
   * afterward, while existing rows stay listed until new rows arrive. Refused
   * with `noSuchLevel` if `path` is not open.
   */
  | { readonly do: "refetchWhenShown"; readonly path: LevelPath }
  /**
   * Starts a fetch for `path` immediately, even if the level is hidden or not
   * yet open, replacing any fetch already in flight for `path`. The reply
   * includes a `promiseId` that resolves via a `promiseEnded` notice with
   * `"ready"` once freshly fetched rows arrive, `"error"` if the fetch fails,
   * or `"disposed"` if the level closes or the grid is disposed first.
   *
   * If `path` is not open yet, its parent level must already be open and have
   * an expandable master row (that row stays collapsed, so prefetched rows
   * appear when it expands later). Otherwise the command is refused with
   * `noSuchLevel`, `noSuchRow`, or `notExpandable` and starts no fetch.
   */
  | { readonly do: "refetchImmediate"; readonly path: LevelPath }
  /**
   * Replaces the whole query of the open level at `path`, goes to page 1, and
   * fetches as `refetchImmediate` does. The rows on screen stay until the answer
   * comes, and also when the fetch fails, after which a refetch asks with the new
   * query again. An edit open in the level is committed first. Writes and failed
   * saves in the levels below are kept and never refuse the command.
   *
   * When the answer does not have the cursor's row, the cursor moves to its
   * first row, unless an edit was opened on the row in the meantime.
   *
   * A query equal to the level's (`queryEquals`) changes nothing, and the reply
   * says `settled: "unchanged"`. Refused with `noSuchLevel` if `path` is not open.
   */
  | { readonly do: "setQuery"; readonly path: LevelPath; readonly query: Query }
  /**
   * Turns the open level at `path` to `page` with the query it has, and is
   * otherwise like `setQuery`. After a turn to an earlier page the cursor moves to
   * the last row of the answer. Refused with `noSuchPage` if the number is not a
   * whole number from 1.
   */
  | { readonly do: "setPage"; readonly path: LevelPath; readonly page: PageRequest }
  /**
   * Reports which rows of the open level at `path` the renderer has mounted, in
   * a grid created with `mountedRows: "reported"`. `rows` replaces the range
   * reported before. The detail levels of an expanded row are opened and fetched
   * only while the row is mounted, along with every master row above it.
   *
   * A fetch under an expanded row that leaves the range is cancelled, unless a
   * promise waits for it, and is sent again when the row is mounted again. Rows
   * that had arrived are kept, and no level closes.
   *
   * Refused with `mountsAllRows` in a grid that mounts every row, and with
   * `noSuchLevel` if `path` is not open.
   */
  | { readonly do: "setMountedRows"; readonly path: LevelPath; readonly rows: MountedRange }
  /**
   * Queues cell writes on rows of the open level at `path` (listed or hidden).
   * Written values appear immediately as pending writes, and the shell runs
   * sequential `commit` effects, each with all the cells of one level that wait,
   * to save them to the data source. Writing the same cell again before its
   * write is sent replaces the queued value, and a failed write stays on the
   * cell until retried, cancelled, or overwritten.
   *
   * `path` can be hidden, and target columns do not need a cell editor
   * configured. A cell that its column locks with `canEdit` is written too,
   * because that holds back only the user. Validation is all-or-nothing, so if any entry in `cells` is
   * invalid, the entire command is refused and no cells are written.
   *
   * Writing a cell on a draft row updates that draft's values in place rather
   * than queuing a separate `"set"` write. Writing a cell on the level's entry
   * row promotes that entry row into a draft under the same key and adds a
   * new entry row below it.
   */
  | {
      readonly do: "writeCells";
      readonly path: LevelPath;
      readonly cells: readonly { readonly rowKey: RowKey; readonly colId: ColId; readonly value: unknown }[];
    }
  /**
   * Appends an unsubmitted draft row with `values` (defaulting to `{}`) after
   * any existing draft rows in the open level at `path`, returning its `rowId`
   * in the reply. The draft is not committed until `submitDraft` runs or the
   * cursor leaves it after a cell on it is edited. Keys in `values` do not need
   * to match schema columns, because all entries are sent on commit. Refused with
   * `notWritable` if the level does not list an entry row (requires both
   * `canCreateDrafts` in schema and writability in `writableLevelNames`, and that
   * the rows on screen are the end of the list and not an earlier page).
   */
  | { readonly do: "addDraft"; readonly path: LevelPath; readonly values?: DraftRow["values"] }
  /**
   * Queues draft row `rowKey` in the open level at `path` for commit (whether
   * unsubmitted, untouched, or previously failed). Commits any edit open on
   * that row first, and marks the row read-only until the data source answers.
   * The reply returns a `promiseId` that resolves via a `promiseEnded` notice
   * with a `WriteOutcome`. When saved, the data source assigns the row's final
   * `rowKey` and `RowId`.
   */
  | { readonly do: "submitDraft"; readonly path: LevelPath; readonly rowKey: RowKey }
  /**
   * Removes the rows in `rowKeys` from the open level at `path` (duplicate keys
   * are deduplicated in first-seen order). An unsubmitted or failed draft is
   * dropped immediately, while any data-source row stays listed and read-only
   * until the data source answers (any failed writes on that row are dropped
   * immediately so cells revert to saved values if the removal is later
   * refused). Any edit open on a removed row is cancelled first. The reply
   * returns `promiseIds` (one per unique key, in order), each resolving via a
   * `promiseEnded` notice with a `WriteOutcome` (`"cancelled"` for dropped
   * drafts). Validation is all-or-nothing.
   */
  | { readonly do: "removeRows"; readonly path: LevelPath; readonly rowKeys: readonly RowKey[] }
  /**
   * Re-queues a failed write (`writeId` from the cell's write state or a
   * `WriteEvent`) at its original position in `DataSync.writes`. Works even if
   * `path` has closed or its row is no longer listed. If an edit is open on
   * the write's row, retrying an `"insert"` commits that edit first, while
   * retrying a `"remove"` cancels it.
   */
  | { readonly do: "retryWrite"; readonly path: LevelPath; readonly writeId: number }
  /**
   * Removes a failed or unsent pending write (`writeId`) so the cell reverts to
   * its saved value (or drops the draft row for an `"insert"`, cancelling any
   * edit open on it). Works even if `path` has closed or its row is no longer
   * listed, and is refused with `writeSent` if a commit for the write is
   * already in flight.
   */
  | { readonly do: "cancelWrite"; readonly path: LevelPath; readonly writeId: number }
  /**
   * Selects or deselects `rowIds`, and leaves the other selected rows as they
   * are. Refused if any of them is not listed or cannot be selected, and then
   * changes none. A row stays selected while it is listed and its level is shown.
   * In a grid of `rowSelection: "single"` the row that is selected takes the place of
   * the one before, and more than one row is refused with `selectsOneRow`.
   */
  | { readonly do: "setRowsSelected"; readonly rowIds: readonly RowId[]; readonly areSelected: boolean }
  /**
   * Handles a primary pointer press on a row as a whole (dispatched by the renderer in a
   * grid of `interactionMode: "row"`). Moves the cursor to the row, as `press` does to a
   * cell, and selects that row and no other. With `hasShift` it selects the rows from
   * the start of the run to this one and no others. The start is the row that was last
   * pressed, or moved to by key, without Shift, or that `toggleRowSelected` selected
   * last. Where that row is no longer selected, the run starts at the cursor. In a grid
   * of `rowSelection: "single"`, `hasShift` changes nothing.
   */
  | { readonly do: "pressRow"; readonly rowId: RowId; readonly hasShift: boolean }
  /**
   * Selects the row, or deselects it if it is selected: what a press with Ctrl or Cmd on
   * a row does, and one on the control at the row's start where the host draws one. With `hasShift` it selects every row from the start of the run to this one,
   * if the start is still selected and in the same level. The other selected rows stay
   * as they are. The cursor stays too, except in a grid of `interactionMode: "row"`,
   * where it goes to the row. In a grid of `rowSelection: "single"` the row takes the place
   * of the one before, and `hasShift` changes nothing. Refused as `setRowsSelected` is.
   */
  | { readonly do: "toggleRowSelected"; readonly rowId: RowId; readonly hasShift: boolean }
  /** Selects or deselects every listed row of the shown level at `path` that can be selected, mounted or not. In a level with pages these are the rows of the loaded page. Selecting is refused with `selectsOneRow` in a grid of `rowSelection: "single"`. */
  | { readonly do: "setAllRowsSelected"; readonly path: LevelPath; readonly areSelected: boolean }
  /** Deselects every row of every level. */
  | { readonly do: "setAllRowsSelected"; readonly path: null; readonly areSelected: false }
  /**
   * Tells the `rowActivated` listeners that `rowId` was opened, as Enter and a
   * press do. Commits an open edit first. It ignores the level's
   * `activatesRowsOn`, which applies only to the user's gestures. Refused with
   * `notActivatable` for a heading, a total and a new row that is not saved.
   */
  | { readonly do: "activateRow"; readonly rowId: RowId }
  /** Stops the grid, drops all open levels and loaded rows, cancels running effects, and refuses all later commands with `disposed`. */
  | { readonly do: "dispose" };

/** Reason returned in `GridReply` when `transition` refuses a command. */
export type GridRefusal =
  /** The target level is not open, or does not exist in the grid schema under its parent level. */
  | { readonly why: "noSuchLevel" }
  /** The target row does not exist in its level. */
  | { readonly why: "noSuchRow" }
  /** The page number is not a whole number from 1. */
  | { readonly why: "noSuchPage" }
  /** The grid was created with `mountedRows: "all"`, so every row counts as mounted and there is nothing to report. */
  | { readonly why: "mountsAllRows" }
  /** The target level is open, but an ancestor master row above it is collapsed. */
  | { readonly why: "levelHidden" }
  /** The target row is loaded in a shown level, but a collapsed outline row in that level hides it. */
  | { readonly why: "rowHidden" }
  /** The row's kind cannot hold the cursor (for example, a static row, or a summary row for a whole-row cursor). */
  | { readonly why: "cannotHoldCursor" }
  /** The cursor is not on a cell of the target cell's level, so a range has no cell there to begin at. */
  | { readonly why: "noRangeStart" }
  /** The grid was created with `cellSelection: "single"`, so it has no range of cells. */
  | { readonly why: "selectsOneCell" }
  /** The command would select more than one row, and the grid was created with `rowSelection: "single"`. */
  | { readonly why: "selectsOneRow" }
  /** The row cannot be selected, because its kind is not one that row-level operations can target or it is the entry row. */
  | { readonly why: "notSelectable" }
  /** The row cannot be opened, because it is a heading, a total or a new row that is not saved. */
  | { readonly why: "notActivatable" }
  /** The target level does not define the requested column ID. */
  | { readonly why: "noSuchColumn" }
  /** For `setDetailsExpanded`: the level declares no child levels or the row kind cannot expand details. For `setRowExpanded`: the row has no deeper rows under it or has a non-expandable row kind (such as `"summary"`). */
  | { readonly why: "notExpandable" }
  /** The level is not in `writableLevelNames`, does not accept drafts or lists none on this page, or the target row is non-writable/non-selectable (including the entry row on `removeRows`). */
  | { readonly why: "notWritable" }
  /** The target row of `submitDraft` is not a draft row, or is an unedited entry row. */
  | { readonly why: "notADraft" }
  /** The row has a queued or in-flight insert or removal, so it cannot be written, submitted, or removed until that commit settles. */
  | { readonly why: "rowBeingSaved" }
  /** The cell cannot be edited because its column has no editor or locks it with `canEdit`, or the cell is not writable, or `openEdit` omitted `at` when the cursor was not on a cell. */
  | { readonly why: "notEditable" }
  /** The command referenced an `editId` that is no longer open. */
  | { readonly why: "staleEdit" }
  /** The command would commit the open edit, but the editor's last report is `"unparsed"`, so the edit stays open. */
  | { readonly why: "editUnparsed" }
  /** No pending write with `writeId` exists for `path` (it was already saved, cancelled, or replaced by a newer write). */
  | { readonly why: "noSuchWrite" }
  /** A commit for the write is already in flight, so the write cannot be cancelled. */
  | { readonly why: "writeSent" }
  /** The write is a draft, queued, or in flight (not failed), so it cannot be retried. */
  | { readonly why: "writeNotFailed" }
  /** The grid is already `"disposed"`, so it refuses all commands. */
  | { readonly why: "disposed" };
