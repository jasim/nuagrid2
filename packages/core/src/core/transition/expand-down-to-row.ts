// Gets a row listed that need not be loaded, listed or in an open level yet.
//
// `expandDownToRow` goes from the root level down to the row. In each level on the way
// it expands what hides the next row. At the first level without rows it opens and
// fetches that level, and says that the caller has to wait for it. Nothing is stored
// of how far it came: once the rows are there, the caller calls it again, and it finds
// what it expanded before expanded already.
//
//   expandDownToRow(line "a" of order "7")
//     orders   loaded, has 7     -> expand 7 and what hides it
//     lines    no rows yet       -> fetch them: "waiting"
//   the lines arrive, and it is called again
//     orders   loaded, has 7     -> nothing left to expand
//     lines    loaded, has "a"   -> "listed"
//
// It looks only among rows that the grid has. Where it cannot know whether the row
// exists, as under a pager, it says so and searches nothing.
//
// It knows nothing of the cursor. What is done with the row once it is listed, and who
// waits meanwhile, is the caller's: see `focus-row.ts`.

import { DataSync } from "../data-sync";
import { ListedRows } from "../listed-rows";
import { OpenLevels } from "../open-levels";
import { Expansion, RowId, type LevelPath, type LevelRow } from "../shared";
import type { GridDraft } from "./grid-draft";

// ============================================================================
// Types
// ============================================================================

/**
 * How far `expandDownToRow` came:
 * - `"listed"`: `row` is listed in a level that is shown.
 * - `"waiting"`: the level at `path`, the one of the row or one above it, has no rows yet, and a fetch for them is out.
 * - `"notThere"`: a level is loaded whole without the row, or the row above has no details.
 * - `"cannotFind"`: the row is not on the loaded page, and the grid cannot know whether another page has it.
 * - `"failed"`: the first rows of a level on the way could not be fetched.
 */
export type WayToRow =
  | { readonly kind: "listed"; readonly row: LevelRow }
  | { readonly kind: "waiting"; readonly path: LevelPath }
  | { readonly kind: "notThere" | "cannotFind" | "failed" };

// ============================================================================
// Updates
// ============================================================================

/** Expands what hides the row `rowId`, level by level from the root, as far as the loaded rows allow, and fetches the first level on the way that has no rows. */
export function expandDownToRow(draft: GridDraft, rowId: RowId): WayToRow {
  const path = RowId.levelPath(rowId);
  const masterRowId = RowId.masterOf(path);
  if (masterRowId !== null) {
    const wayToMaster = expandDownToRow(draft, masterRowId);
    if (wayToMaster.kind !== "listed") return wayToMaster;
    const masterPath = RowId.levelPath(masterRowId);
    if (!OpenLevels.canExpandDetails(draft.current().openLevels, masterPath, wayToMaster.row)) {
      return { kind: "notThere" };
    }
    expandDetails(draft, masterPath, masterRowId);
  }

  const { rowsByLevel, sync } = draft.current();
  const rows = rowsByLevel.get(path);
  if (rows === undefined || !ListedRows.isLoaded(rows)) {
    if (DataSync.loadAt(sync, path)?.status === "error") return { kind: "failed" };
    draft.fetchFirstRows(path);
    return { kind: "waiting", path };
  }

  const row = ListedRows.byId(rows, rowId);
  if (row === undefined) return { kind: ListedRows.page(rows) === null ? "notThere" : "cannotFind" };
  expandRowsAbove(draft, path, ListedRows.rowIdsAbove(rows, rowId));
  return { kind: "listed", row };
}

// ============================================================================
// Internal
// ============================================================================

/** Expands those of `rowIds`, rows of `path`, that are collapsed. */
function expandRowsAbove(draft: GridDraft, path: LevelPath, rowIds: readonly RowId[]): void {
  const { rowExpansion } = draft.current();
  const collapsed = rowIds.filter((rowId) => !Expansion.isExpanded(rowExpansion, rowId));
  if (collapsed.length > 0) draft.setRowExpansion(Expansion.expandRows(rowExpansion, collapsed), path, collapsed);
}

function expandDetails(draft: GridDraft, path: LevelPath, rowId: RowId): void {
  const { detailsExpansion } = draft.current();
  if (Expansion.isExpanded(detailsExpansion, rowId)) return;
  draft.setDetailsExpansion(Expansion.setRowExpanded(detailsExpansion, rowId, true), path, [rowId]);
}
