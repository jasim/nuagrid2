// The grid's state, and what one input changed in it.
//
// Each part of the state belongs to one module, which alone reads and changes
// what is inside it. The modules do not know of each other: `transition` hands
// one what it needs of another, and gathers what they say they changed. The
// expansion record is a value of a shared module that no part of the state
// owns: `transition` changes it and hands Open levels its answers.

import type { Cursor, CursorChange } from "../cursor";
import type { DataSync, LevelShape, SyncChange } from "../data-sync";
import type { GridEffects } from "../effects";
import type { ListedRows } from "../listed-rows";
import type { LevelsChange, OpenLevels } from "../open-levels";
import type { Expansion, LevelPath, PMap, RowId, RowsChange, SomeRows } from "../shared";

/** A grid takes commands while it is live. One that has faulted can only be disposed. */
export type GridLife = "live" | "faulted" | "disposed";

/** What the grid's data source can do, which the grid is told once, for its life. */
export type SourceAbilities = {
  /** The names of the levels whose rows can be written. */
  readonly writableLevelNames: readonly string[];
  /** For Data sync, by level name. */
  readonly shapes: Readonly<Record<string, LevelShape>>;
};

export type GridState = {
  /** A pure state is never `"faulted"`; the shell produces that life when `transition` throws. */
  readonly life: Exclude<GridLife, "faulted">;
  /** Which levels are open. */
  readonly openLevels: OpenLevels;
  /** Which rows show their detail levels, whether or not they are listed now. */
  readonly detailsExpansion: Expansion;
  /** The rows of each open level. */
  readonly rowsByLevel: PMap<LevelPath, ListedRows>;
  /** The user's writes that are not saved, and what is fetched for each open level. */
  readonly sync: DataSync;
  /** The names of the levels whose rows can be written. Fixed for the life of the grid. */
  readonly writableLevelNames: readonly string[];
  /** Where the user is, and the edit open there. */
  readonly cursor: Cursor;
  /** The next `PromiseId`. No number is used twice. */
  readonly nextPromiseId: number;
  /** The id of the next edit. No number is used twice. */
  readonly nextEditId: number;
  /** The outside work that should be running. It follows from the rest, and is kept because working it out costs more the more levels are open. */
  readonly effects: GridEffects;
};

/**
 * The state while an input is being drafted. `effects` is left out because it
 * is out of date until `finalize` recomputes it.
 */
export type DraftGridState = Omit<GridState, "effects">;

/**
 * One thing an input changed, as the module that changed it says it. Each
 * names the level it is about by its path, or names none with null. `finalize`
 * reads these to find the topics, notices and effects that follow. Nothing
 * that changes the state is decided from them.
 */
export type GridChange =
  | { readonly kind: "sync"; readonly path: LevelPath | null; readonly change: SyncChange }
  /** A write came, went or stands elsewhere. Its level need not be open, so none is named. */
  | { readonly kind: "writes"; readonly path: null }
  | { readonly kind: "rows"; readonly path: LevelPath; readonly change: RowsChange }
  /** The level that opened or closed. */
  | { readonly kind: "levels"; readonly path: LevelPath; readonly change: LevelsChange }
  /** Rows of the level at `path` were expanded or collapsed: some, or "all" of them; with path null, every row of every level. */
  | { readonly kind: "detailsExpansion"; readonly path: LevelPath | null; readonly rowIds: SomeRows<RowId> }
  /** The cursor was put somewhere, perhaps where it was, or an edit opened or ended there. */
  | { readonly kind: "cursor"; readonly path: null; readonly change: CursorChange }
  | { readonly kind: "disposed"; readonly path: null }
  /** The host's own code threw, and it changed nothing. */
  | { readonly kind: "hostError"; readonly path: null; readonly error: Error };
