// Node table: the rows of one level as a data source gave them, in order. The
// only entry to this directory.
//
// A data source makes tables and `listed-rows` reads them. Nobody else sees how
// rows are kept, so that can change here alone:
//
// - `node-table.ts`  the functions, and what each promises.
// - `node-arrangement.ts` which rows of a table are included, and in what order.
// - `node-storage.ts` how the rows are kept in memory. Only those two use it.

export {
  arrange,
  isNodeArrangement,
  rearrange,
  withTableHoldingPlace,
  type ArrangementRule,
  type NodeArrangement,
} from "./node-arrangement";
export {
  createNodeTable,
  isNodeTable,
  NO_NODES,
  nodeAt,
  nodeCount,
  nodeTableChange,
  positionOf,
  scanNodes,
  updateNodes,
  type NodesVisitor,
  type NodeTable,
  type NodeTableChange,
  type NodeTableOptions,
  type NodeTableResult,
} from "./node-table";
