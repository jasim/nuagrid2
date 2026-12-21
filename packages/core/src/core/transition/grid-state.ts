// The grid's state, and what one input changed in it.
//
// Each part of the state belongs to one module, which alone reads and changes
// what is inside it. The modules do not know of each other: `transition` hands
// one what it needs of another, and gathers what they say they changed.

import type { DataSync, SyncChange } from "../data-sync";
import type { GridEffects } from "../effects";
import type { ListedRows } from "../listed-rows";
import type { LevelsChange, OpenLevels } from "../open-levels";
import type { CursorState, LevelPath, PMap, RowsChange } from "../shared";

/** A grid takes commands while it is live. One that has faulted can only be disposed. */
export type GridLife = "live" | "faulted" | "disposed";

export type GridState = {
  /** A pure state is never `"faulted"`; the shell produces that life when `transition` throws. */
  readonly life: Exclude<GridLife, "faulted">;
  /** Which levels are open. */
  readonly openLevels: OpenLevels;
  /** The rows of each open level. */
  readonly rowsByLevel: PMap<LevelPath, ListedRows>;
  /** What is fetched for each open level. */
  readonly sync: DataSync;
  /** Always "none" until the cursor can move. */
  readonly cursor: CursorState;
  /** Always false until the grid can write. */
  readonly hasUnsavedWork: boolean;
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
  | { readonly kind: "sync"; readonly path: LevelPath; readonly change: SyncChange }
  | { readonly kind: "rows"; readonly path: LevelPath; readonly change: RowsChange }
  /** For a row that shows or hides its details, the row's level; for a level that opened or closed, that level. */
  | { readonly kind: "levels"; readonly path: LevelPath; readonly change: LevelsChange }
  | { readonly kind: "disposed"; readonly path: null }
  /** The host's own code threw, and it changed nothing. */
  | { readonly kind: "hostError"; readonly path: null; readonly error: Error };
