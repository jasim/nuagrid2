// Test helper that flattens all currently mounted rows into a single top-to-bottom
// array by reading the same selector views that `GridLevelRows` and `GridRow` use
// (each level's `rowSequence`, followed recursively by each row's `detailPaths`).
//
// Tests use this as an independent oracle for `core/movement`. Unlike
// `core/movement`, it visits every mounted row (`O(rows)`), so it is for tests only.

import { ListedRows, type RowReference } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import type { LevelPath } from "../src/core/shared";
import type { GridState } from "../src/core/transition";
import { select, topics } from "../src/selectors";

/** Every row mounted for `state`, in order across levels. */
export function mountedRows(state: GridState): readonly RowReference[] {
  const found: RowReference[] = [];
  const mountLevel = (path: LevelPath): void => {
    const sequence = select(state, topics.rowSequence(path));
    if (!sequence) return;
    for (const row of ListedRows.referencesBetween(sequence, 0, ListedRows.count(sequence))) {
      found.push(row);
      select(state, topics.row(row.id))!.detailPaths.forEach(mountLevel);
    }
  };
  mountLevel(OpenLevels.rootPath(state.openLevels));
  return found;
}
