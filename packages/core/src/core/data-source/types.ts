// What a host writes so that a grid can read its rows, wherever they are.
//
// The grid asks and the data source answers: rows are never pushed into a
// grid. A grid calls `level` for each level it opens, fetches that level's
// rows, and disposes the level when it closes. When rows change outside the
// grid, the data source says where, and the grid fetches them again.

import type { GridPath, TreeNode } from "../shared";

export type DataSource = {
  /** The level at `path`. Called each time a grid opens that level. */
  level(path: GridPath): DataSourceLevel;
  /**
   * Calls `listener` with the path of a level whose rows changed outside the
   * grid, until the returned function is called. A level that no grid has open
   * need not be named; naming it does nothing.
   */
  subscribeRowsChanged?(listener: (path: GridPath) => void): () => void;
};

/** One level of rows, for as long as a grid has it open. */
export type DataSourceLevel = {
  /**
   * Reads the level's rows as they are now. It may answer at once or with a
   * promise; to fail, throw or reject. `signal` aborts when the grid no longer
   * wants the answer, which it then ignores.
   */
  fetch(signal: AbortSignal): FetchAnswer | Promise<FetchAnswer>;
  dispose?(): void;
};

export type FetchAnswer = {
  /**
   * The rows of this level alone: their `children` are not read. A node that
   * is the same object as in the last answer is not drawn again, so a node
   * must never be changed in place: answer with a new node for a row that
   * changed.
   */
  readonly nodes: readonly TreeNode[];
};
