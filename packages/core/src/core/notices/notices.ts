// Derives one-way `GridNotice` notifications from a completed transition for
// the host and renderer. Unlike `GridEffect`s, notices never feed results back
// into `transition`.
//
// `noticesOf` translates each recorded `GridChange` in order (`error`,
// `promiseEnded`, `WriteEvent`, and `DomNotice`), then appends at most one
// `cursorChanged` notice by comparing the pre- and post-transition cursor
// locations (omitted when the grid is disposed).
//
// `DomNotice` requests (`focusCursor`, `focusCellEditor`, `returnFocusToGrid`,
// `reveal`) are executed by the renderer after committing the React render for
// the transition so newly mounted target elements exist in the DOM. Automatic
// relocations with `{ focus: "keep", scroll: "keep" }` emit no `dom` notice
// (except moving from a row to `"none"`, which emits `returnFocusToGrid`).
// Opening an edit requests `focusCellEditor`, while ending an edit requests
// `focusCursor` only when ended by a command that left the cursor on the same
// cell.

import { Cursor, type CursorChange, type CursorLocation } from "../cursor";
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
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome | WriteOutcome }
  /** Emitted when a commit settles a write (superseded failed writes emit no `writeFailed` notice). */
  | WriteEvent
  | DomNotice;

/** Renderer-bound DOM instruction scoped to `path` (the cursor's target level, or the level left when moving to `"none"`). */
export type DomNotice = { readonly kind: "dom"; readonly path: LevelPath; readonly request: DomRequest };

/** DOM action requested by a `DomNotice`. */
export type DomRequest =
  /** Move keyboard focus to the cursor's cell (or row for a whole-row cursor). */
  | { readonly kind: "focusCursor" }
  /** Move keyboard focus into the open cell editor. */
  | { readonly kind: "focusCellEditor" }
  /** When the cursor becomes `"none"`, move keyboard focus to the grid's outer container if focus was inside the old cursor cell/row (leaving unrelated focus alone). */
  | { readonly kind: "returnFocusToGrid" }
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
  const notices = noticesOfChanges(changes, cause === "command" && hasCursorStayed);
  if (after.life === "disposed" || hasCursorStayed) return notices;
  return [...notices, { kind: "cursorChanged", location }];
}

// ============================================================================
// Internal
// ============================================================================

/** Minimal state slice compared across a transition to decide `cursorChanged` and post-edit focus. */
type ComparedState = Pick<DraftGridState, "life" | "cursor">;

/** Translates each `GridChange` into its notices, using `isCursorFocusedAfterEdit` to request `focusCursor` when an edit closes on the same cell during a command. */
function noticesOfChanges(changes: readonly GridChange[], isCursorFocusedAfterEdit: boolean): readonly GridNotice[] {
  return changes.flatMap((each): readonly GridNotice[] => {
    switch (each.kind) {
      case "sync":
        return noticesOfSyncChange(each.change);
      case "levels":
      case "detailsExpansion":
      case "rowExpansion":
      case "rows":
      case "writes":
      case "disposed":
        return [];
      case "cursor":
        return domNoticesOf(each.change, isCursorFocusedAfterEdit);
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
function domNoticesOf(change: CursorChange, isCursorFocusedAfterEdit: boolean): readonly DomNotice[] {
  switch (change.kind) {
    case "editOpened":
      return [{ kind: "dom", path: RowId.levelPath(change.rowId), request: FOCUS_CELL_EDITOR }];
    case "editEnded":
      return isCursorFocusedAfterEdit
        ? [{ kind: "dom", path: RowId.levelPath(change.rowId), request: FOCUS_CURSOR }]
        : [];
    // Saving a draft swaps its row ID without moving the cursor, so the renderer preserves focus without a DOM notice.
    case "rowRenamed":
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
