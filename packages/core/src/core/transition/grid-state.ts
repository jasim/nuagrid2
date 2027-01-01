// Types for the grid's state (`GridState`, `DraftGridState`) and the change
// records that a transition produces (`GridChange`).
//
// Most fields on `GridState` store opaque values from separate domain modules
// (`open-levels`, `listed-rows`, `data-sync`, and `cursor`), so callers read
// and update each field through its module's exported functions. Those modules
// do not import each other, so the `transition` module passes values between
// them as arguments and wraps their returned changes as `GridChange` entries.
// Also, `detailsExpansion` and `rowExpansion` store values of the shared
// `Expansion` type, so the `transition` module updates them directly with
// `Expansion` functions and passes `OpenLevels` and `ListedRows` callbacks that
// check whether a row is expanded.

import type { Cursor, CursorChange } from "../cursor";
import type { DataSync, SyncChange } from "../data-sync";
import type { GridEffects } from "../effects";
import type { ListedRows } from "../listed-rows";
import type { LevelsChange, OpenLevels } from "../open-levels";
import type {
  CellActivation,
  CellActivationContext,
  Expansion,
  Interaction,
  LevelPath,
  LevelRow,
  PersistentMap,
  RowId,
  RowsChange,
  SelectedRows,
  SomeRows,
} from "../shared";

// ============================================================================
// Types
// ============================================================================

/**
 * Intermediate `GridState` used while drafting a transition before `finalize`
 * runs. It omits `effects` because `effects` is stale until `finalize`
 * recomputes it from the recorded `GridChange` list.
 */
export type DraftGridState = Interaction & {
  /** Whether the grid is `"live"` or `"disposed"`. This field excludes `"faulted"` because only the shell sets that status when `transition` throws. */
  readonly life: Exclude<GridLife, "faulted">;
  /** Grid schema (`GridStructure`) and which levels are open, including hidden detail levels under collapsed rows. */
  readonly openLevels: OpenLevels;
  /** Which rows are expanded to show detail levels, including rows not currently loaded, so a row's expanded setting persists when its level reloads or closes and reopens. */
  readonly detailsExpansion: Expansion;
  /** Which rows have the rows under them in their own level listed, including rows not currently loaded. Stored separately from `detailsExpansion` so expanding every parent in a tree leaves detail levels unchanged. */
  readonly rowExpansion: Expansion;
  /** Loaded rows for each open level, and which of them no collapsed row hides, with pending writes overlaid on top of saved row values. */
  readonly rowsByLevel: PersistentMap<LevelPath, ListedRows>;
  /** Unsaved writes across the grid (even after their level closes), in-flight fetches and commits, and which open levels are stale. */
  readonly sync: DataSync;
  /** Level names whose rows can be written, copied from `SourceAbilities` and fixed until the grid is disposed. */
  readonly writableLevelNames: readonly string[];
  /** Current cursor location (cell, row, or nowhere), any open cell editor at that cell, and the last column ID the cursor was on for each level name. */
  readonly cursor: Cursor;
  /** Rows that the user or the host selected, in any level. Each is listed, in a shown level, so that nobody removes rows that the user cannot see. */
  readonly selectedRows: SelectedRows;
  /** Row where the next run of selected rows starts, which a press or a key with Shift makes, or `null` before the first. It counts only while it is one of `selectedRows`, so nothing clears it. */
  readonly rowSelectionStart: RowId | null;
  /** Next unused `PromiseId`, incremented for each command that returns a promise so IDs are never reused. */
  readonly nextPromiseId: number;
  /** Next unused edit ID, incremented each time a cell edit opens so IDs are never reused. */
  readonly nextEditId: number;
  /** Next unused number for `createDraftKey`, incremented for each new row and entry row so no two rows in the grid share a key. */
  readonly nextDraftNumber: number;
};

/** Complete immutable state of a grid, passed into and returned by `transition`. */
export type GridState = DraftGridState & {
  /**
   * Outside work (fetches, commits, and the outside-change subscription) that
   * the shell runs for this state. It is derived from the other fields and
   * cached here because recomputing it from scratch scans every open level, so
   * `finalize` recomputes level effects only for the levels listed in `changes`.
   */
  readonly effects: GridEffects;
};

/**
 * A single change recorded while drafting a transition.
 *
 * `finalize` reads the recorded `GridChange` list to recompute `effects`
 * (updating level effects only for levels that opened, closed, or whose fetch
 * started, finished or was cancelled), invalidate selector topics, and build notices. Because
 * code that updates `DraftGridState` never reads `GridChange`, these entries
 * affect only those `finalize` outputs.
 */
export type GridChange =
  /** A fetch started, finished or was cancelled, a promise ended, or a write event occurred in `DataSync`. */
  | { readonly kind: "sync"; readonly change: SyncChange }
  /** Pending writes in `DataSync` changed (added, updated, retried, failed, saved, or cancelled). */
  | { readonly kind: "writes" }
  /** Loaded rows or their pending cell values changed for the open level at `path`. */
  | { readonly kind: "rows"; readonly path: LevelPath; readonly change: RowsChange }
  /** The level at `path` opened or closed. */
  | { readonly kind: "levels"; readonly path: LevelPath; readonly change: LevelsChange }
  /** `detailsExpansion` changed for `rowIds` (specific rows or `"all"`) in `path`, or for every row of every level when `path` is `null`. */
  | { readonly kind: "detailsExpansion"; readonly path: LevelPath | null; readonly rowIds: SomeRows<RowId> }
  /** `rowExpansion` changed for `rowIds` (specific rows or `"all"`) in `path`, or for every row of every level when `path` is `null`. A `rows` change follows for each level whose listed rows changed. */
  | { readonly kind: "rowExpansion"; readonly path: LevelPath | null; readonly rowIds: SomeRows<RowId> }
  /** The cursor moved (including to its current location, because DOM focus or scroll requests can still follow), its row received a new ID from a save, or a cell edit opened or ended. */
  | { readonly kind: "cursor"; readonly change: CursorChange }
  /** `rowIds` were selected or deselected. */
  | { readonly kind: "rowsSelected"; readonly rowIds: readonly RowId[] }
  /** A level that has selected rows lists its rows anew, so the selected ones may be in another order. */
  | { readonly kind: "selectedRowsReordered" }
  /** The user pressed Down past the grid's last row, or Up past its first, and the root level at `path` has a page there, so `finalize` emits a `focusPager` notice. No state changes. */
  | { readonly kind: "pagerReached"; readonly path: LevelPath; readonly button: "next" | "previous" }
  /** The user ran the action of the cell in `context`, so `finalize` emits a notice of the same name. No state changes. */
  | { readonly kind: "cellActivated"; readonly activation: CellActivation; readonly context: CellActivationContext }
  /** The user or the host opened `row` of the level at `path`, so `finalize` emits a notice of the same name. No state changes. */
  | { readonly kind: "rowActivated"; readonly row: LevelRow; readonly path: LevelPath }
  /** The grid transitioned to `"disposed"`, so `finalize` invalidates the root `grid` topic. */
  | { readonly kind: "disposed" }
  /** A host or data-source callback threw or returned an invalid report, so `finalize` emits an `error` notice (it does not invalidate topics or recompute effects for this entry). */
  | { readonly kind: "hostError"; readonly error: Error };

/**
 * Lifecycle status of a grid:
 * - `"live"`: processes commands and runs effects.
 * - `"faulted"`: `transition` threw in the shell, so every command except
 *   `dispose` throws and no effects run.
 * - `"disposed"`: permanently stopped, so commands are refused and no effects
 *   run.
 */
export type GridLife = "live" | "faulted" | "disposed";

/**
 * Capabilities of the data source, passed once to `createGridState` and fixed
 * until the grid is disposed.
 */
export type SourceAbilities = {
  /** Level names whose rows can be written, so write and edit commands on other levels are refused. */
  readonly writableLevelNames: readonly string[];
};
