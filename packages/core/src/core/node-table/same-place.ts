import type { TreeNode } from "../shared";

/** Whether only the values of `node` may differ from those of `before`, so that a list of rows shows the same of both. */
export function hasSamePlace(before: TreeNode, node: TreeNode): boolean {
  return (
    before.rowKey === node.rowKey &&
    (before.kind ?? "record") === (node.kind ?? "record") &&
    before.variant === node.variant
  );
}
