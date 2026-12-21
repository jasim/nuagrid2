// What expanding or collapsing rows shows or hides, followed once an input has
// been performed. A level is shown while every row above it is expanded; a
// hidden level keeps its rows and has no fetch out, and a shown one owes none.
//
// It costs as many levels as are open under the rows that changed, and the
// rows of those that are shown again or whose own rows' expansion changed. A
// level that was shown before the input and still is, and whose rows are
// expanded as they were, is not walked again: what it opened then still holds,
// as long as its rows did not change between the two, which holds while only
// commands share a transition (an effect result is an input of its own). It is
// still asked for any fetch it owes, so that a batch of commands that hides a
// level, asks it for a fetch and shows it again leaves it owing nothing.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import { Expansion, type LevelPath } from "../shared";
import { createGridDraft, isShownIn, type GridDraftResult } from "./grid-draft";
import type { DraftGridState } from "./grid-state";

/**
 * For each row an input expanded or collapsed, or each row of a level or the
 * grid: opens its levels if it is expanded and shown; withdraws the fetch of
 * each level under it that is now hidden; and gives each that is shown again
 * the fetch it owes, and the levels of its rows that were expanded while it
 * was hidden. `before` is the state the input was performed on.
 */
export function followExpansion(before: DraftGridState, performed: GridDraftResult): GridDraftResult {
  const changed = performed.changes.flatMap((change) => (change.kind === "detailsExpansion" ? [change] : []));
  if (changed.length === 0) return performed;

  const draft = createGridDraft(performed.state);
  const after = performed.state.detailsExpansion;
  /** Whether a level was shown before the input, with its rows expanded as they are now. */
  const isAsBefore = (path: LevelPath) =>
    isShownIn(before, path) && Expansion.isAlikeForList(before.detailsExpansion, after, path);
  for (const { path: changedPath, rowIds } of changed) {
    // Every row of every level is every row of the root and of the levels under it.
    const path = changedPath ?? OpenLevels.rootPath(draft.current().openLevels);
    draft.followRows(path, rowIds);
    // Parents come before the levels under them, so a level's own new levels are seen in turn.
    for (const each of OpenLevels.under(draft.current().openLevels, path, rowIds)) {
      if (!draft.isShown(each)) {
        draft.updateSync(each, (sync) => DataSync.withdrawFetch(sync, each));
      } else {
        draft.updateSync(each, (sync) => DataSync.resumeFetch(sync, each));
        if (!isAsBefore(each)) draft.followRows(each, "all");
      }
    }
  }
  const followed = draft.finish();
  return { state: followed.state, changes: performed.changes.concat(followed.changes) };
}
