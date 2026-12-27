// Public entry point for `core/node-table`. Re-exports `NodeTable`,
// `NodeArrangement`, and the depth-based outline helpers.
//
// Data sources construct `NodeTable` and `NodeArrangement` values and
// `listed-rows` reads them through this entry point, keeping internal storage
// encapsulated in `node-storage.ts`:
// - `node-table.ts`: immutable ordered row table and read/update/diff API.
// - `node-arrangement.ts`: filtered and/or sorted view over a `NodeTable`.
// - `outline.ts`: depth-based hierarchy and collapsed-row filtering functions.
// - `node-storage.ts`: internal chunked copy-on-write storage shared by the three above.

import type * as nodeArrangement from "./node-arrangement";
import type * as nodeTable from "./node-table";

export * as NodeArrangement from "./node-arrangement";
export type NodeArrangement = nodeArrangement.NodeArrangement;
export type { ArrangementRule } from "./node-arrangement";

export * as NodeTable from "./node-table";
export type NodeTable = nodeTable.NodeTable;
export type { NodesVisitor, NodeTableChange, NodeTableOptions, NodeTableResult } from "./node-table";

export { hasNodesUnder, nodesAbove, withoutNodesUnderCollapsed, withSameNodesLeftOut } from "./outline";
