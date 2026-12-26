import { depthOf, type RowNode } from "../shared";

/**
 * Whether `before` and `after` give a row the same `RowRef` (key, kind and
 * variant) and stand as far in, so that only their values may differ and the
 * level's `RowSequence` stays as it was. A row at another depth may be under
 * another row, and so be hidden or not, though it stands at the same place.
 */
export function hasSameRowRef(before: RowNode, after: RowNode): boolean {
  return (
    before.rowKey === after.rowKey &&
    (before.kind ?? "record") === (after.kind ?? "record") &&
    before.variant === after.variant &&
    depthOf(before) === depthOf(after)
  );
}
