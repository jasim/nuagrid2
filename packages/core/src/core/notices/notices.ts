// Derives one-way `GridNotice` notifications from a completed transition for
// the host and renderer. Unlike `GridEffect`s, notices never feed results back
// into `transition`.
//
// `noticesOf` translates each recorded `GridChange` in order (`error`,
// `promiseEnded`, `WriteEvent`, `cellActivated`, `rowActivated`, and
// `DomNotice`), then appends at most one `cursorChanged` notice by comparing the
// pre- and post-transition cursor locations (omitted when the grid is disposed).
//
// `DomNotice` requests (all but `focusPager`) are executed by the renderer
// after committing the React render for the transition so newly mounted target
// elements exist in the DOM. Automatic
// relocations with `{ focus: "keep", scroll: "keep" }` emit no `dom` notice
// (except moving from a row to `"none"`, which emits `returnFocusToGrid`).
// Opening an edit requests `focusCellEditor`, while ending an edit requests
// `focusCursor` only when ended by a command that left the cursor on the same
// cell and did not lead to the pager. `focusPager` is for the pager, which the
// host places outside the grid. It is then the only focus request of its
// transition, so the grid never takes focus back from the pager.

import { Cursor, type CursorChange, type CursorLocation, type FocusRowOutcome } from "../cursor";
import type { FetchOutcome, SyncChange } from "../data-sync";
import { RowId, type ColId, type LevelPath, type PromiseId, type WriteEvent, type WriteOutcome } from "../shared";
import type { DraftGridState, GridChange, GridInput } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** One-way notification returned in `GridTransition.notices` for the host or renderer. */
export type GridNotice =
  /**
   * Emitted when a fetch fails or returns invalid data (also reflected on the
   * level's load status), when `subscribeRowsChanged` fails or emits an
   * unreadable change, or when `commit` breaks its return contract.
   */
  | { readonly kind: "error"; readonly error: Error }
  /** Emitted once at the end of a transition when the final cursor `location` differs from before (omitted when the grid is disposed). */
  | { readonly kind: "cursorChanged"; readonly location: CursorLocation }
  /** Resolves a `PromiseId` returned in an earlier `GridReply` with its final `outcome` (emitted exactly once per ID). */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: PromiseOutcome }
  /** Emitted when a commit settles a write (superseded failed writes emit no `writeFailed` notice). */
  | WriteEvent
  /** The change as it was recorded: the shell calls `activation.run` with `context`, or tells the host which `row` was opened. */
  | Extract<GridChange, { readonly kind: "cellActivated" | "rowActivated" }>
  | DomNotice;

/** How what a promise waited for ended: a fetch, a save or a `focusRow`. */
export type PromiseOutcome = FetchOutcome | WriteOutcome | FocusRowOutcome;

/** Renderer-bound DOM instruction scoped to `path` (the cursor's target level, the level left when moving to `"none"`, or the root level for `focusPager`). */
export type DomNotice = { readonly kind: "dom"; readonly path: LevelPath; readonly request: DomRequest };

/** DOM action requested by a `DomNotice`. */
export type DomRequest =
  /** Move keyboard focus to the cursor's cell (or row for a whole-row cursor). */
  | { readonly kind: "focusCursor" }
  /** Move keyboard focus into the open cell editor. */
  | { readonly kind: "focusCellEditor" }
  /** When the cursor becomes `"none"`, move keyboard focus to the grid's outer container if focus was inside the old cursor cell/row (leaving unrelated focus alone). */
  | { readonly kind: "returnFocusToGrid" }
  /**
   * Move keyboard focus to `button` of the pager of the level at `path`: the user
   * pressed Down on the grid's last row, or Enter in an editor there, and a next
   * page exists, or pressed Up on its first row and an earlier page exists. The
   * cursor and the page stay as they are until the user presses the button. A host
   * with its own pager listens for this with `onDomNotice`, and may focus its
   * button at once. If no pager takes focus, it stays on the cursor.
   */
  | { readonly kind: "focusPager"; readonly button: "next" | "previous" }
  /** Scroll the cell `(rowId, colId)` into view, or the whole row when `colId` is `null`. */
  | { readonly kind: "reveal"; readonly rowId: RowId; readonly colId: ColId | null };

// ============================================================================
// Reads
// ============================================================================

/** Derives all `GridNotice`s for a transition from `before` to `after` given `changes` and `cause` (`"command"` or `"result"`). */
export function noticesOf(
  before: ComparedState,
  after: ComparedState,
  changes: readonly GridChange[],
  cause: GridInput["kind"],
): readonly GridNotice[] {
  const location = Cursor.locationOf(after.cursor);
  const hasCursorStayed = Cursor.locationEquals(Cursor.locationOf(before.cursor), location);
  const isPagerReached = changes.some(({ kind }) => kind === "pagerReached");
  const notices = noticesOfChanges(changes, cause === "command" && hasCursorStayed && !isPagerReached);
  if (after.life === "disposed" || hasCursorStayed) return notices;
  return [...notices, { kind: "cursorChanged", location }];
}

// ============================================================================
// Internal
// ============================================================================

/** Minimal state slice compared across a transition to decide `cursorChanged` and post-edit focus. */
type ComparedState = Pick<DraftGridState, "life" | "cursor">;

/** Translates each `GridChange` into its notices, using `isCursorFocusedAfterEdit` to request `focusCursor` when an edit closes on the same cell during a command that does not lead to the pager. */
function noticesOfChanges(changes: readonly GridChange[], isCursorFocusedAfterEdit: boolean): readonly GridNotice[] {
  return changes.flatMap((each): readonly GridNotice[] => {
    switch (each.kind) {
      case "sync":
        return noticesOfSyncChange(each.change);
      case "levels":
      case "detailsExpansion":
      case "rowExpansion":
      case "rows":
      case "rowsSelected":
      case "selectedRowsReordered":
      case "writes":
      case "disposed":
        return [];
      case "cellActivated":
      case "rowActivated":
        return [each];
      case "cursor":
        return each.change.kind === "focusRowEnded"
          ? [{ kind: "promiseEnded", promiseId: each.change.promiseId, outcome: each.change.outcome }]
          : domNoticesOf(each.change, isCursorFocusedAfterEdit);
      case "pagerReached":
        return [{ kind: "dom", path: each.path, request: { kind: "focusPager", button: each.button } }];
      case "hostError":
        return [{ kind: "error", error: each.error }];
    }
  });
}

function noticesOfSyncChange(change: SyncChange): readonly GridNotice[] {
  switch (change.kind) {
    case "load":
      return change.error ? [{ kind: "error", error: change.error }] : [];
    case "promiseEnded":
      return [change];
    case "event":
      return [change.event];
  }
}

/** Derives the `DomNotice`s for a single `CursorChange`. */
function domNoticesOf(
  change: Exclude<CursorChange, { kind: "focusRowEnded" }>,
  isCursorFocusedAfterEdit: boolean,
): readonly DomNotice[] {
  switch (change.kind) {
    case "editOpened":
      return [{ kind: "dom", path: RowId.levelPath(change.rowId), request: FOCUS_CELL_EDITOR }];
    case "editEnded":
      return isCursorFocusedAfterEdit
        ? [{ kind: "dom", path: RowId.levelPath(change.rowId), request: FOCUS_CURSOR }]
        : [];
    // Saving a draft swaps its row ID without moving the cursor, so the renderer preserves focus without a DOM notice.
    case "rowRenamed":
    case "rangeChanged":
      return [];
    case "placed":
      return domNoticesOfMove(change);
  }
}

/** Emits `focusCursor` and/or `reveal` per `placement`, or `returnFocusToGrid` when moving from a row to `"none"`. */
function domNoticesOfMove({ from, to, placement }: Extract<CursorChange, { kind: "placed" }>): readonly DomNotice[] {
  if (to.at === "none") {
    return from.at === "none"
      ? []
      : [{ kind: "dom", path: RowId.levelPath(from.rowId), request: RETURN_FOCUS_TO_GRID }];
  }
  const path = RowId.levelPath(to.rowId);
  const notices: DomNotice[] = [];
  if (placement.focus === "take") notices.push({ kind: "dom", path, request: FOCUS_CURSOR });
  if (placement.scroll === "reveal") {
    notices.push({
      kind: "dom",
      path,
      request: { kind: "reveal", rowId: to.rowId, colId: to.at === "cell" ? to.colId : null },
    });
  }
  return notices;
}

const FOCUS_CURSOR: DomRequest = { kind: "focusCursor" };
const FOCUS_CELL_EDITOR: DomRequest = { kind: "focusCellEditor" };
const RETURN_FOCUS_TO_GRID: DomRequest = { kind: "returnFocusToGrid" };
