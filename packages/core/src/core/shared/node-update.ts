import type { RowKey } from "./identity";
import type { TreeNode } from "./level-row";

/** A change to one row of a level, which its key names. A position would go wrong as soon as another row moved. */
export type NodeUpdate =
  /** Puts `node` in place of the row with its key. */
  | { readonly do: "replace"; readonly node: TreeNode }
  /** Puts `node` before the row with the key `beforeRowKey`, or at the end. */
  | { readonly do: "insert"; readonly node: TreeNode; readonly beforeRowKey?: RowKey }
  | { readonly do: "remove"; readonly rowKey: RowKey };
