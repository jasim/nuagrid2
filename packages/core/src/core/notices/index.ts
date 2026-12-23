// Notices: one-way notifications for the host or renderer. Nothing comes back from one.
//
// A `dom` notice asks the renderer to perform DOM work for a cursor move
// (`Placement`): focusing the cursor's element and/or scrolling it into view.
// The renderer runs these requests after committing the update from the same
// transition, since the target cell may have just mounted. Moves that keep
// both focus and scroll position (such as automatic cursor relocations when a
// row is removed or hidden) emit no `dom` notice: the cursor's new element
// takes the focus of the old. A cursor that goes to `"none"` has no new
// element, so that move does emit one, however it treats focus.
//
// An edit that opens asks for focus in its editor. One that a command ends
// leaves the cursor's cell with no editor to have the focus, so it asks for focus
// there, unless the same command moves the cursor: how that move treats focus
// then counts. One that a result ends asks for nothing: no result takes focus.
//
// A notice says what one change was, except `cursorChanged`, which compares the
// cursor before the transition with the one after: a transition can move the
// cursor more than once, and the host hears once, and only if it ended
// somewhere else.

import { Cursor, type CursorChange, type CursorLocation } from "../cursor";
import type { FetchOutcome, SyncChange } from "../data-sync";
import { RowId, type ColId, type LevelPath, type PromiseId, type WriteEvent } from "../shared";
import type { DraftGridState, GridChange, GridInput } from "../transition";

export type GridNotice =
  /**
   * The host's own code failed. Either a level's rows could not be had or could
   * not be shown, which that level's `status` and `error` say too, or the data
   * source could not be listened to or made a report that cannot be read.
   */
  | { readonly kind: "error"; readonly error: Error }
  /** The cursor is somewhere else than before the input: at `location`. Not made for a grid that ended. */
  | { readonly kind: "cursorChanged"; readonly location: CursorLocation }
  /** What the promise `promiseId`, which a command's reply gave, waited for has ended. Each id ends once. */
  | { readonly kind: "promiseEnded"; readonly promiseId: PromiseId; readonly outcome: FetchOutcome }
  /** A write was answered. One that failed says nothing when the user has written its cell again since: that write is now the one that counts. */
  | WriteEvent
  | DomNotice;

/** A request of the renderer, about the level at `path`: the level of the cursor's row, or of the row it left for `"none"`. */
export type DomNotice = { readonly kind: "dom"; readonly path: LevelPath; readonly request: DomRequest };

/** What the renderer is asked to do in the DOM. */
export type DomRequest =
  /** Give keyboard focus to the cursor's cell, or to its row for a cursor on the whole row. */
  | { readonly kind: "focusCursor" }
  /** Give keyboard focus to the editor of the cursor's cell. */
  | { readonly kind: "focusCellEditor" }
  /**
   * The cursor is nowhere now. If its cell or row had keyboard focus, give
   * that to the grid's outermost box, from where a key places the cursor again.
   * Focus that is anywhere else stays.
   */
  | { readonly kind: "returnFocusToGrid" }
  /** Scroll the cell of `rowId` in `colId` into view, or the whole row for null. */
  | { readonly kind: "reveal"; readonly rowId: RowId; readonly colId: ColId | null };

/** What a notice is made from by comparing, and not from a change. */
type ComparedState = Pick<DraftGridState, "life" | "cursor">;

/** The notices of the transition that made `after` from `before` by `changes`, for a command or a result: those of each change, in order, then `cursorChanged`. */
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

/** `isCursorFocusedAfterEdit`: an edit that ended leaves its focus to the cursor's cell. */
function noticesOfChanges(changes: readonly GridChange[], isCursorFocusedAfterEdit: boolean): readonly GridNotice[] {
  return changes.flatMap((each): readonly GridNotice[] => {
    switch (each.kind) {
      case "sync":
        return noticesOfSyncChange(each.change);
      case "levels":
      case "detailsExpansion":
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
      switch (change.outcome) {
        case "ready":
        case "error":
        case "disposed":
          return [{ kind: "promiseEnded", promiseId: change.promiseId, outcome: change.outcome }];
        // A write's outcome. No command makes a write that is waited for, so no promise ends so.
        case "saved":
        case "refused":
        case "unclear":
        case "cancelled":
          return [];
      }
    case "requests":
      return [];
    case "event":
      return [change.event];
  }
}

/** Derives the DOM notices for a cursor change. For a move: `focusCursor`, then `reveal`, or `returnFocusToGrid` when the cursor moves from a row to `"none"`. */
function domNoticesOf(change: CursorChange, isCursorFocusedAfterEdit: boolean): readonly DomNotice[] {
  if (change.kind !== "placed") {
    const path = RowId.levelPath(change.rowId);
    if (change.kind === "editOpened") return [{ kind: "dom", path, request: FOCUS_CELL_EDITOR }];
    return isCursorFocusedAfterEdit ? [{ kind: "dom", path, request: FOCUS_CURSOR }] : [];
  }
  const { from, to, placement } = change;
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
