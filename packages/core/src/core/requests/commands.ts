// What a host may ask of the grid, and why the grid may refuse it.

import type { ColId, LevelPath, RowId } from "../shared";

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
   */
  | { readonly do: "press"; readonly rowId: RowId; readonly colId: ColId }
  /**
   * Dispatches a keyboard event to the grid. `key` is the browser's
   * `KeyboardEvent.key` value. `pressedOn` is `"cursor"` when focus is on the
   * cursor's cell or row, or `"grid"` when focus is on the outer grid
   * container (where only movement keys apply). See `key-map.ts` for bindings.
   * The reply includes `consumed: true` if the grid handled the key.
   * `rowsPerPage` is the number of rows visible in the viewport (at least 1),
   * used only for Page Down and Page Up.
   */
  | {
      readonly do: "key";
      readonly key: string;
      readonly pressedOn: "cursor" | "grid";
      readonly shift: boolean;
      readonly ctrl: boolean;
      readonly alt: boolean;
      readonly meta: boolean;
      readonly rowsPerPage: number;
    }
  /** Show or hide the detail levels under a row. Hidden levels keep their rows and the fetches that are out for them, and ask for nothing more until they are shown again. */
  | { readonly do: "setDetailsExpanded"; readonly rowId: RowId; readonly expanded: boolean }
  /**
   * Expand or collapse every row of the level at `path`, those it lists later
   * included, but not the rows of the levels under them; with null, every row
   * of every level. A row set one at a time since then keeps what it was set to.
   */
  | { readonly do: "setAllDetailsExpanded"; readonly path: LevelPath | null; readonly expanded: boolean }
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
  | { readonly why: "disposed" };
