// Row comparison shared by `node-table.ts` and `node-arrangement.ts` (internal to
// `core/node-table`).

import { depthOf, isContextOnly, rowKindOf, type RowNode } from "../shared";

// ============================================================================
// Reads
// ============================================================================

/**
 * Returns `true` when `before` and `after` have the same `rowKey`, `kind`,
 * `variant`, `depth`, `hasDetails` and `isContextOnly`, so only cell values can
 * differ and the level's `RowSequence` stays unchanged. Depth is checked too
 * because a depth change alters which parent row encloses this row, `hasDetails`
 * because the detail levels open under a row close when it has none, and
 * `isContextOnly` because a row that newly has it is expanded.
 */
export function hasSameRowReference(before: RowNode, after: RowNode): boolean {
  return (
    before.rowKey === after.rowKey &&
    rowKindOf(before) === rowKindOf(after) &&
    before.variant === after.variant &&
    depthOf(before) === depthOf(after) &&
    before.hasDetails === after.hasDetails &&
    isContextOnly(before) === isContextOnly(after)
  );
}
