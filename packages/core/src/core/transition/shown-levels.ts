// What expanding or collapsing rows shows or hides, followed once an input has
// been performed. A level is shown while every row above it is expanded; a
// hidden level keeps its rows and has no fetch out.
//
// It costs as much as the levels under the rows that changed, and the rows of
// those that are shown again.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import { RowId } from "../shared";
import { createGridDraft, type GridDraftResult } from "./grid-draft";

/**
 * For each row an input expanded or collapsed, or each row of a level or the
 * grid: opens its levels if it is expanded and shown; withdraws the fetch of
 * each level under it that is now hidden; and gives each that is shown again
 * the fetch it owes, and the levels of its rows that were expanded while it
 * was hidden.
 */
export function followExpansion(performed: GridDraftResult): GridDraftResult {
  const changed = performed.changes.flatMap((change) => (change.kind === "detailsExpansion" ? [change] : []));
  if (changed.length === 0) return performed;

  const draft = createGridDraft(performed.state);
  for (const { path: changedPath, rowIds } of changed) {
    // Every row of every level is every row of the root and of the levels under it.
    const path = changedPath ?? OpenLevels.rootPath(draft.current().openLevels);
    draft.followRows(path, rowIds);
    const rowKeys = rowIds === "all" ? "all" : rowIds.map(RowId.rowKey);
    // Parents come before the levels under them, so a level's own new levels are seen in turn.
    for (const each of OpenLevels.under(draft.current().openLevels, path, rowKeys)) {
      if (draft.isShown(each)) {
        draft.updateSync(each, (sync) => DataSync.resumeFetch(sync, each));
        draft.followRows(each, "all");
      } else {
        draft.updateSync(each, (sync) => DataSync.withdrawFetch(sync, each));
      }
    }
  }
  const followed = draft.finish();
  return { state: followed.state, changes: performed.changes.concat(followed.changes) };
}
