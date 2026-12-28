// Row mutation type (`NodeUpdate`) accepted by `NodeTable.update` and
// `InMemoryDataSource`. Type-only module with no runtime code.

import type { RowKey } from "./identity";
import type { RowNode } from "./level-row";

// ============================================================================
// Types
// ============================================================================

/** Incremental mutation applied to a `NodeTable` or `InMemoryDataSource`, identifying target rows by `RowKey` rather than by index so concurrent row moves do not shift targets. */
export type NodeUpdate =
  /** Replaces the existing row matching `node.rowKey`. */
  | { readonly kind: "replace"; readonly node: RowNode }
  /** Inserts `node` immediately before `beforeRowKey`, or appends it at the end when `beforeRowKey` is omitted. */
  | { readonly kind: "insert"; readonly node: RowNode; readonly beforeRowKey?: RowKey }
  /** Removes the existing row matching `rowKey`. */
  | { readonly kind: "remove"; readonly rowKey: RowKey };
