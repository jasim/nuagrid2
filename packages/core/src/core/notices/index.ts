// Notices: what the host or the renderer should hear of, once. Nothing comes back from one.
//
// A `dom` notice asks the renderer to do in the DOM what a cursor move says
// of it (`Placement`): to focus the cursor's cell, and to scroll it into view.
// The renderer carries a request out after it has drawn the change that came
// with it, since the cell may be one the same transition made appear. A move
// that keeps focus and keeps the scroll position asks for nothing, as do the
// moves the code that removes or hides the cursor's row makes.

import type { CursorChange } from "../cursor";
import { RowId, type ColId, type LevelPath } from "../shared";
import type { GridChange } from "../transition";

export type GridNotice =
  /** A level's rows could not be had, or could not be shown. */
  | { readonly kind: "loadFailed"; readonly error: Error }
  /** The host's own code threw where no level is to blame. */
  | { readonly kind: "hostError"; readonly error: Error }
  | DomNotice;

/** A request of the renderer, about the level at `path`: the level of the cursor's row. */
export type DomNotice = { readonly kind: "dom"; readonly path: LevelPath; readonly request: DomRequest };

/** What the renderer is asked to do in the DOM. */
export type DomRequest =
  /** Give keyboard focus to the cursor's cell, or to its row for a cursor on the whole row. */
  | { readonly kind: "focusCursor" }
  /** Scroll the cell of `rowId` in `colId` into view, or the whole row for null. */
  | { readonly kind: "reveal"; readonly rowId: RowId; readonly colId: ColId | null };

/** The notices that follow from `changes`, in order. */
export function noticesOf(changes: readonly GridChange[]): readonly GridNotice[] {
  return changes.flatMap((each): readonly GridNotice[] => {
    switch (each.kind) {
      case "sync":
        return each.change.error ? [{ kind: "loadFailed", error: each.change.error }] : [];
      case "levels":
      case "detailsExpansion":
      case "rows":
      case "disposed":
        return [];
      case "cursor":
        return domNoticesOf(each.change);
      case "hostError":
        return [{ kind: "hostError", error: each.error }];
    }
  });
}

/** What a move of the cursor asks of the DOM: focus first, then the scroll, and nothing for a move to no cursor. */
function domNoticesOf({ to, placement }: CursorChange): readonly DomNotice[] {
  if (to.at === "none") return [];
  const path = RowId.levelPath(to.rowId);
  const notices: DomNotice[] = [];
  if (placement.focus === "take") notices.push({ kind: "dom", path, request: FOCUS_CURSOR });
  if (placement.scroll === "reveal") {
    notices.push({ kind: "dom", path, request: { kind: "reveal", rowId: to.rowId, colId: to.at === "cell" ? to.colId : null } });
  }
  return notices;
}

const FOCUS_CURSOR: DomRequest = { kind: "focusCursor" };
