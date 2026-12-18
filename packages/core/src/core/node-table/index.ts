// Node table: the rows of one level as a data source gave them, in order. The
// only entry to this directory.
//
// A data source makes tables and `listed-rows` reads them. Nobody else sees how
// rows are kept, so that can change here alone:
//
// - `node-table.ts`  the functions, and what each promises.
// - `node-arrangement.ts` which rows of a table are included, and in what order.
// - `node-storage.ts` how the rows are kept in memory. Only those two use it.

import * as nodeArrangement from "./node-arrangement";
import * as nodeTable from "./node-table";

export type NodeArrangement = nodeArrangement.NodeArrangement;
export const NodeArrangement = nodeArrangement;
export type { ArrangementRule } from "./node-arrangement";

export type NodeTable = nodeTable.NodeTable;
export const NodeTable = nodeTable;
export type { NodesVisitor, NodeTableChange, NodeTableOptions, NodeTableResult } from "./node-table";
