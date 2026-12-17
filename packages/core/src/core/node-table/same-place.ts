import type { TreeNode } from "../shared";

/** Whether only the values of `after` may differ from those of `before`, so that a list of rows shows the same of both. */
export function hasSamePlace(before: TreeNode, after: TreeNode): boolean {
  return (
    before.rowKey === after.rowKey &&
    (before.kind ?? "record") === (after.kind ?? "record") &&
    before.variant === after.variant
  );
}
