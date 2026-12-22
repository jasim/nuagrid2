// The rows a grid mounts, top to bottom, as one plain list: the judge of where a
// key moves the cursor. It is made from the views the renderer mounts from, in
// the way `GridLevelRows` and `GridRow` read them: each level's row sequence,
// and under each row the levels its view gives as `details`. It costs as much as
// there are rows, which only a test may, and shares nothing with `core/movement`, which
// never makes such a list.

import { ListedRows, type RowRef } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import type { LevelPath } from "../src/core/shared";
import type { GridState } from "../src/core/transition";
import { select, topics } from "../src/selectors";

/** Every row mounted for `state`, in order across levels. */
export function mountedRows(state: GridState): readonly RowRef[] {
  const found: RowRef[] = [];
  const mountLevel = (path: LevelPath): void => {
    const sequence = select(state, topics.rowSequence(path));
    if (!sequence) return;
    for (const row of ListedRows.refsBetween(sequence, 0, ListedRows.count(sequence))) {
      found.push(row);
      select(state, topics.row(row.id))!.details.forEach(mountLevel);
    }
  };
  mountLevel(OpenLevels.rootPath(state.openLevels));
  return found;
}
