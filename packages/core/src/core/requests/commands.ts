// What a host may ask of the grid, and why the grid may refuse it.

import type { LevelPath, RowId } from "../shared";

export type GridCommand =
  /** Show or hide the detail levels under a row. Their rows are fetched when they are shown, each time. */
  | { readonly do: "setDetailsExpanded"; readonly rowId: RowId; readonly expanded: boolean }
  /** Fetch the rows of the level at `path` again, as after a fetch that failed. The rows it has stay until the new ones come. */
  | { readonly do: "refetch"; readonly path: LevelPath }
  /** End the grid. It lets go of its rows, and refuses every later command. */
  | { readonly do: "dispose" };

/** Why a command did not apply. */
export type GridRefusal =
  | { readonly why: "noSuchLevel" }
  | { readonly why: "noSuchRow" }
  /** The row has no detail levels to show. */
  | { readonly why: "notExpandable" }
  | { readonly why: "disposed" };
