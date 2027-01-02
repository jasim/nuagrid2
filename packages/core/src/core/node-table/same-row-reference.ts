// Row comparison shared by `node-table.ts` and `node-arrangement.ts` (internal to
// `core/node-table`).

import { depthOf, rowKindOf, type RowNode } from "../shared";

// ============================================================================
// Reads
// ============================================================================

/**
 * Returns `true` when `before` and `after` have the same `rowKey`, `kind`,
 * `variant`, `depth` and `canExpandDetails`, so only cell values can differ and
 * the level's `RowSequence` stays unchanged. Depth is checked too because a depth
 * change alters which parent row encloses this row, and `canExpandDetails` because
 * the detail levels open under a row close when it becomes `false`.
 */
export function hasSameRowReference(before: RowNode, after: RowNode): boolean {
  return (
    before.rowKey === after.rowKey &&
    rowKindOf(before) === rowKindOf(after) &&
    before.variant === after.variant &&
    depthOf(before) === depthOf(after) &&
    before.canExpandDetails === after.canExpandDetails
  );
}
