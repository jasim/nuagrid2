// Node table: the rows of one level as a data source gave them, in order. The
// only entry to this directory.
//
// A data source makes tables and `level-rows` reads them. Nobody else sees how
// rows are kept, so that can change here alone:
//
// - `node-table.ts`  the functions, and what each promises.
// - `node-storage.ts` how the rows are kept in memory. Only `node-table.ts` uses it.

export {
  arrangeNodes,
  createNodeTable,
  isNodeTable,
  NO_NODES,
  nodeAt,
  nodeCount,
  nodeTableChange,
  positionOf,
  scanNodes,
  updateNodes,
  type CreateNodeTableOptions,
  type NodesVisitor,
  type NodeTable,
  type NodeTableChange,
  type NodeTableResult,
} from "./node-table";
