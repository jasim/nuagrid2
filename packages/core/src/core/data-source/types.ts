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
import type { CommitOperation, CommitResult, LevelPath, OutsideRowsChange, RowNode } from "../shared";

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
  /**
   * Saves changes to the rows of the level at `path`, and answers at once or with
   * a promise. The grid calls it for one level at a time, and not again until it
   * has answered. Left out, the grid's rows cannot be written.
   *
   * The answer must have exactly one result for each of `operations`, in the same order,
   * and a new row that is saved must come with its `node`. An insert has the new
   * row's values and no key: the data source, or its server, gives the saved row
   * its key, and the grid knows the row by that from then on. Anything else is an
   * error: the grid tells the `error` listeners, and takes every save of the call
   * to be unclear, with that error as the reason. When the server's own answer
   * leaves something out, it is for the data source to find it, or to say
   * `unclear` for that change. When it throws or rejects, every save is unclear too.
   *
   * An answer can say what the row, its master row and the level's chrome rows
   * now hold. What was saved as it was sent need be neither said nor reported.
   * Anything else a save changed that its answer does not say, such as the master
   * row's total, other rows, their order, where a row stands in a tree or a group,
   * what a heading counts or a level further up, is for the data source to report as
   * rows changed (`subscribeRowsChanged`), once the save is made: a report sent
   * before that reads the old rows. The grid reads no level again by itself after a
   * confirmed save. After an unclear one it does, for the level and those above it,
   * since nobody can say what was saved.
   *
   * The level may have closed since the user made the change.
   */
  commit?(
    path: LevelPath,
    operations: readonly CommitOperation[],
  ): readonly CommitResult[] | Promise<readonly CommitResult[]>;
  /** What is so of the levels of each name, which is read once, when a grid starts. A level that is not named has the defaults. */
  readonly levelAbilities?: Readonly<Record<string, LevelAbilities>>;
};

/** What a data source says of every level of one name. */
export type LevelAbilities = {
  /** Whether its rows can be written. Default: true, when there is a `commit`. */
  readonly canWrite?: boolean;
};

export type FetchAnswer = {
  /**
   * The rows of this level alone: their `childLevels` are not read. A node that
   * is the same object as in the last answer keeps its mounted row unchanged, so a node
   * must never be changed in place: answer with a new node for a row that
   * changed.
   *
   * A list is gone through on every fetch, to check it and to find what changed.
   * With many rows, keep a `NodeTable` and answer with what `updateNodes` makes of
   * it, which costs as much as the updates. To sort or filter, answer with an
   * arrangement of the table.
   *
   * In a tree each node has its `depth`, and stands after the row it is under
   * (`layOutByParentKey` puts flat rows so), and so do the rows of a group after its
   * heading (`layOutByGroups`). Filter and sort first, and lay out last:
   * an arrangement that leaves out a laid-out row puts those under it under another.
   */
  readonly nodes: readonly RowNode[] | NodeTable | NodeArrangement;
};
