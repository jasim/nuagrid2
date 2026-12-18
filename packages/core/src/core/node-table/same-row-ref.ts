import type { RowNode } from "../shared";

/**
 * Whether `before` and `after` give a row the same `RowRef` (key, kind and
 * variant), so that only their values may differ and the level's `RowSequence`
 * stays as it was.
 */
export function hasSameRowRef(before: RowNode, after: RowNode): boolean {
  return (
    before.rowKey === after.rowKey &&
    (before.kind ?? "record") === (after.kind ?? "record") &&
    before.variant === after.variant
  );
}
