// What a host writes so that a grid can read its rows, wherever they are.
//
// The grid asks and the data source answers: rows are never pushed into a
// grid. A grid fetches the rows of each level it opens, naming the level by its
// path; the data source keeps nothing for a level between calls. When rows
// change outside the grid, the data source says where, and the grid fetches
// them again.
//
// Names: a "row" is what a level has and a user sees, and what is done to one is
// said of rows (`replaceRows`, `subscribeRowsChanged`). A "node" is the
// `RowNode` that holds a row's data, so whatever holds or takes those is named
// for nodes (`FetchAnswer.nodes`, `NodeUpdate`).

import type { NodeArrangement, NodeTable } from "../node-table";
import type { LevelPath, OutsideRowsChange, RowNode } from "../shared";

export type DataSource = {
  /**
   * Reads the rows of the level at `path` as they are now. It may answer at
   * once or with a promise; to fail, throw or reject. `signal` aborts when the
   * grid no longer wants the answer, which it then ignores.
   */
  fetch(request: { readonly path: LevelPath }, signal: AbortSignal): FetchAnswer | Promise<FetchAnswer>;
  /**
   * Calls `listener` with what changed each time rows change outside the grid,
   * until the returned function is called. There is no need to know what a grid
   * has open: it passes over a level it has not.
   */
  subscribeRowsChanged?(listener: (change: OutsideRowsChange) => void): () => void;
};

export type FetchAnswer = {
  /**
   * The rows of this level alone: their `childLevels` are not read. A node that
   * is the same object as in the last answer is not drawn again, so a node
   * must never be changed in place: answer with a new node for a row that
   * changed.
   *
   * A list is gone through on every fetch, to check it and to find what changed.
   * With many rows, keep a `NodeTable` and answer with what `updateNodes` makes of
   * it, which costs as much as the updates. To sort or filter, answer with an
   * arrangement of the table.
   */
  readonly nodes: readonly RowNode[] | NodeTable | NodeArrangement;
};
