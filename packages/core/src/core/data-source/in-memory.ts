// Synchronous `DataSource` backed by an in-memory tree of `RowNode`s where each
// parent node stores its detail levels in `childLevels`.
//
// Each level serves the list supplied by the host plus any incremental updates
// made through `updateRows` or `commit`, until the host supplies a new list via
// `replaceRows` or replaces a parent node with a different child-level array.
// Incremental updates are stored separately from the host's arrays so updating
// a detail level does not rebuild ancestor nodes or mutate host data.
//
// Whenever `commit`, `updateRows`, or `replaceRows` changes a level, this data
// source notifies all `subscribeRowsChanged` listeners (including the grid that
// committed, so sorted, filtered, laid out or totalled rows refresh after a
// save). It does not track which levels a grid has open.
//
// `fetch` sorts and filters by the query it is given. To cut pages, wrap `fetch`
// with `cutPage`.
//
// Example usage:
//
//   const source = createInMemoryDataSource(initialOrders, { columns: { orders: orderColumns } });
//   source.updateRows(rootPath, [{ kind: "insert", node: newOrder }]);
//   source.replaceRows(nextOrders);

import { createFilterPredicate, type FilterableColumn } from "../filter";
import { NodeArrangement, NodeTable, type ArrangementRule } from "../node-table";
import {
  LevelPath,
  queryEquals,
  type ColumnSortKey,
  type CommitOperation,
  type CommitResult,
  type NodeUpdate,
  type OutsideRowsChange,
  type Query,
  type RowKey,
  type RowNode,
  type SomeRows,
  type SortDescriptor,
} from "../shared";
import type { DataSource, FetchAnswer } from "./types";

/** Synchronous in-memory `DataSource` with host mutation methods (`replaceRows` and `updateRows`). */
export type InMemoryDataSource = Omit<DataSource, "fetch" | "commit"> & {
  /**
   * Returns the current rows of the level at `path` synchronously, filtered by
   * `query.filter` and sorted by each entry of `query.sort` in turn. Rows of
   * kind `"summary"` and `"static"` stay under any filter. Without a sort and a filter, or
   * without a `query`, returns every row in the order the level holds them.
   *
   * Returns an empty array if the level's parent row does not exist, or returns
   * the raw host value if it could not be converted into a `NodeTable` so the
   * grid can report the validation error. To present rows as a tree or in
   * groups, with a total, or one page at a time, wrap `fetch` with
   * `layOutByParentKey`, `layOutByGroups`, `appendTotalRow` or `cutPage`.
   *
   * Throws if the query sorts or filters a level that has no entry in
   * `InMemoryDataSourceOptions.columns`. Throws an error that names the column
   * if a sorted column has neither `compare` nor `sortKeys`, or if
   * `createFilterPredicate` refuses a condition.
   */
  fetch(request: { readonly path: LevelPath; readonly query?: Query }, signal?: AbortSignal): FetchAnswer;
  /**
   * Applies each operation in `operations` sequentially to the level at `path`
   * and returns one `CommitResult` per operation. Refuses `"set"` and `"remove"`
   * when no row has that `rowKey`, refuses `"insert"` when `createRowKey`
   * returns an existing key or the node is invalid, and refuses all operations
   * when the level has no valid `NodeTable`. Appends inserted rows to the end
   * of the level (so add a total in `fetch`, and do not keep one among the rows,
   * where a new row would come below it), removes only the named row (leaving
   * any rows laid out under it untouched), and notifies `subscribeRowsChanged`
   * listeners once if any operation succeeded.
   */
  commit(path: LevelPath, operations: readonly CommitOperation[]): readonly CommitResult[];
  /**
   * Replaces the root row list and clears all prior `updateRows` and `commit`
   * overlays at every depth. Preserve object references for unchanged rows and
   * child-level arrays, because the grid skips re-rendering identical `RowNode`
   * objects and only refetches child levels whose array reference changed.
   * Never mutate a node or list in place, and instead create new objects along the changed
   * path instead. Does nothing if the root table reference is unchanged and no
   * child levels had stored updates.
   */
  replaceRows(nodes: readonly RowNode[]): void;
  /**
   * Applies `updates` to the level at `path` (whether open or closed) without
   * altering the original arrays passed by the host or any other level. Stored
   * updates for child levels under a replaced row are preserved unless the
   * replacement node supplies a different child-level array reference. Throws
   * without changing state if the level's parent row does not exist, its data
   * is not a valid `NodeTable`, or `NodeTable.update` rejects `updates`.
   */
  updateRows(path: LevelPath, updates: readonly NodeUpdate[]): void;
};

/** Subset of `ColumnSchema` fields by which the in-memory data source sorts and filters. */
export type QueryColumn = Pick<FilterableColumn, "id" | "filter"> & {
  readonly compare?: (a: unknown, b: unknown) => number;
  /** Fields to sort by instead of the column's own value, the most significant first. */
  readonly sortKeys?: readonly ColumnSortKey[];
};

/** Options for `createInMemoryDataSource`. */
export type InMemoryDataSourceOptions = {
  /**
   * Columns of each level, by level name. A level needs its columns here to be
   * sorted or filtered, because the columns hold the comparisons and the filter
   * types.
   */
  readonly columns?: Readonly<Record<string, readonly QueryColumn[]>>;
  /**
   * Generates the `RowKey` for a new row committed via `insert` at `path` with
   * `values`. If omitted, generates `"new-1"`, `"new-2"`, etc., skipping any
   * key already present in the level.
   */
  readonly createRowKey?: (path: LevelPath, values: RowNode["values"]) => RowKey;
};

const NO_NODES: readonly RowNode[] = [];
/** Sentinel returned by `nodesAt` when a level's parent row does not exist. */
const PARENT_GONE = Symbol("parent gone");
/** Above this count of rows with changed child-level lists, report `"all"` because enumerating individual keys costs more than a full refresh. */
const MAX_NAMED_ROWS = 1000;

/** Mutable overlay node for the root or any level that has been updated (or has an updated descendant). */
type UpdatedLevel = {
  /** Original host value for this level, whose stored updates remain valid until the host supplies a different reference. */
  given: unknown;
  /** Current `NodeTable` with stored updates applied, or `given` as-is when `NodeTable.create` rejected it. */
  nodes: unknown;
  /** Child `UpdatedLevel` entries keyed by parent `RowKey`, then by child level name. */
  readonly updatedLevelsUnder: Map<RowKey, Map<string, UpdatedLevel>>;
};

/** Rows of a level as `query` sorts and filters them by `columns`. */
type QueriedRows = {
  readonly query: Query;
  /** Tells apart levels that share one table, as all child levels that the host left out do. */
  readonly columns: readonly QueryColumn[];
  readonly arrangement: NodeArrangement;
};

/** Creates a synchronous `InMemoryDataSource` initialized with root `nodes`. */
export function createInMemoryDataSource(
  nodes: readonly RowNode[],
  { columns: columnsByLevelName = {}, createRowKey }: InMemoryDataSourceOptions = {},
): InMemoryDataSource {
  let root = createUpdatedLevel(nodes, nodesOf(nodes));
  // Tracks every root `LevelPath` seen in `fetch` so `replaceRows` can report the root path each connected grid uses.
  const rootPaths = new Set<LevelPath>();
  const listeners = new Set<(change: OutsideRowsChange) => void>();
  const listByOnlyChild = new WeakMap<object, readonly unknown[]>();
  // The last sorted and filtered rows of each level. The grid fetches again after each save, and
  // `NodeArrangement.rearrange` then places only the changed rows, where a new sort would go through every row.
  // An entry is kept by the level's current table, so it is collected with that table.
  const lastQueriedRows = new WeakMap<NodeTable, QueriedRows>();
  let lastRowKeyNumber = 0;

  // -- Reading --

  function nodesAt(path: LevelPath): unknown {
    const updated = updatedLevelAt(path);
    if (updated) return updated.nodes;
    const { parentPath, parentRowKey, childLevelName } = LevelPath.parent(path)!;
    return nodesOf(childNodes(findNodeByKey(nodesAt(parentPath), parentRowKey), childLevelName));
  }

  function updatedLevelAt(path: LevelPath): UpdatedLevel | undefined {
    const above = LevelPath.parent(path);
    if (above === null) return root;
    return updatedLevelAt(above.parentPath)?.updatedLevelsUnder.get(above.parentRowKey)?.get(above.childLevelName);
  }

  /** Extracts the host's child-level entry from `parentNode`, returning `PARENT_GONE` if `parentNode` is absent. */
  function childNodes(parentNode: RowNode | undefined, childLevelName: string): unknown {
    if (!parentNode) return PARENT_GONE;
    const entry: unknown = parentNode.childLevels?.[childLevelName];
    if (entry === undefined) return NO_NODES;
    return typeof entry === "object" && entry !== null && !Array.isArray(entry) ? listOf(entry) : entry;
  }

  /** Wraps a single-object child-level entry in a cached 1-element array so repeated reads return the same reference. */
  function listOf(onlyChild: object): readonly unknown[] {
    const list = listByOnlyChild.get(onlyChild) ?? [onlyChild];
    listByOnlyChild.set(onlyChild, list);
    return list;
  }

  /** Returns the rows of `table` that match `query`, in the order it asks for, or `table` itself when it asks for no sort and no filter. */
  function queryRows(path: LevelPath, table: NodeTable, query: Query): NodeTable | NodeArrangement {
    if (!query.sort?.length && !query.filter) return table;
    const levelName = LevelPath.levelName(path);
    const columns = columnsByLevelName[levelName];
    if (!columns) {
      throw new Error(
        `Level "${levelName}": the query sorts or filters it, but the data source was given no \`columns\` for it.`,
      );
    }
    const last = lastQueriedRows.get(table);
    const arrangement =
      last?.columns === columns && queryEquals(last.query, query)
        ? NodeArrangement.rearrange(last.arrangement, table)
        : NodeArrangement.arrange(table, createArrangementRule(query, columns));
    lastQueriedRows.set(table, { query, columns, arrangement });
    return arrangement;
  }

  // -- Updating --

  /** Keeps the last queried rows of a level when `after` replaces its table `before`, so that the next fetch places only the rows that changed. */
  function keepLastQueriedRows(before: NodeTable, after: NodeTable): void {
    const last = lastQueriedRows.get(before);
    if (last) lastQueriedRows.set(after, last);
  }

  /** Returns the `UpdatedLevel` for `path`, creating intermediate overlay entries along the path as needed. */
  function ensureUpdatedLevelAt(path: LevelPath): UpdatedLevel {
    const known = updatedLevelAt(path);
    if (known) return known;
    const { parentPath, parentRowKey, childLevelName } = LevelPath.parent(path)!;
    const { updatedLevelsUnder, nodes } = ensureUpdatedLevelAt(parentPath);
    const given = childNodes(findNodeByKey(nodes, parentRowKey), childLevelName);
    const level = createUpdatedLevel(given, nodesOf(given));
    updatedLevelsUnder.set(
      parentRowKey,
      (updatedLevelsUnder.get(parentRowKey) ?? new Map()).set(childLevelName, level),
    );
    return level;
  }

  /**
   * Resets or removes stored child-level updates under `rowKey` wherever `node`
   * (or its absence) no longer has the same host child-level list reference.
   */
  function dropEndedUpdates({ updatedLevelsUnder }: UpdatedLevel, rowKey: RowKey, node: RowNode | undefined): void {
    const levels = updatedLevelsUnder.get(rowKey);
    levels?.forEach((level, levelName) => {
      const given = childNodes(node, levelName);
      if (given === level.given) return;
      level.given = given;
      level.nodes = nodesOf(given);
      for (const each of level.updatedLevelsUnder.keys())
        dropEndedUpdates(level, each, findNodeByKey(level.nodes, each));
      if (level.updatedLevelsUnder.size === 0) levels.delete(levelName);
    });
    if (levels?.size === 0) updatedLevelsUnder.delete(rowKey);
  }

  /** Generates the next sequential `new-<n>` key that is not already in `table` (in case the host used a matching key). */
  function createNextRowKey(table: NodeTable): RowKey {
    let rowKey: RowKey;
    do rowKey = `new-${++lastRowKeyNumber}`;
    while (NodeTable.positionOf(table, rowKey) !== -1);
    return rowKey;
  }

  /**
   * Converts a `CommitOperation` into a `NodeUpdate` for `table`, or returns
   * `undefined` if `"set"` targets a missing row. `replacedNodes` has the rows
   * that earlier operations of the commit replace.
   */
  function updateOf(
    path: LevelPath,
    table: NodeTable,
    replacedNodes: ReadonlyMap<RowKey, RowNode>,
    operation: CommitOperation,
  ): NodeUpdate | undefined {
    switch (operation.kind) {
      case "set": {
        const node = replacedNodes.get(operation.rowKey) ?? NodeTable.byKey(table, operation.rowKey);
        const values = { ...node?.values, [operation.colId]: operation.value };
        return node && { kind: "replace", node: { ...node, values } };
      }
      case "insert": {
        const { values, variant } = operation;
        const rowKey = createRowKey ? createRowKey(path, values) : createNextRowKey(table);
        const levelName = LevelPath.levelName(path);
        return { kind: "insert", node: { rowKey, levelName, values, ...(variant !== undefined && { variant }) } };
      }
      case "remove":
        return { kind: "remove", rowKey: operation.rowKey };
    }
  }

  /** Stores `after` as the updated table for `path`, drops superseded child updates, and notifies listeners. */
  function storeUpdates(path: LevelPath, before: NodeTable, after: NodeTable, updates: readonly NodeUpdate[]): void {
    const level = ensureUpdatedLevelAt(path);
    level.nodes = after;
    keepLastQueriedRows(before, after);

    const nodesAfter = new Map(
      updates.map((update) =>
        update.kind === "remove" ? [update.rowKey, undefined] : [update.node.rowKey, update.node],
      ),
    );
    const changedUnderRowKeys: RowKey[] = [];
    nodesAfter.forEach((node, rowKey) => {
      dropEndedUpdates(level, rowKey, node);
      if (node && !hasSameChildLevels(NodeTable.byKey(before, rowKey), node)) changedUnderRowKeys.push(rowKey);
    });
    report(path, changedUnderRowKeys);
  }

  function report(path: LevelPath, changedUnderRowKeys: SomeRows<RowKey>): void {
    const change =
      changedUnderRowKeys !== "all" && changedUnderRowKeys.length === 0 ? { path } : { path, changedUnderRowKeys };
    for (const listener of [...listeners]) listener(change);
  }

  return {
    fetch({ path, query = {} }) {
      if (LevelPath.parent(path) === null) rootPaths.add(path);
      const nodes = nodesAt(path);
      if (NodeTable.is(nodes)) return { nodes: queryRows(path, nodes, query) };
      return { nodes: nodes === PARENT_GONE ? NO_NODES : (nodes as readonly RowNode[]) };
    },

    subscribeRowsChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    replaceRows(nodes) {
      const { nodes: nodesBefore, updatedLevelsUnder } = root;
      root = createUpdatedLevel(nodes, nodesOf(nodes, NodeTable.is(nodesBefore) ? nodesBefore : undefined));
      if (root.nodes === nodesBefore && updatedLevelsUnder.size === 0) return;
      if (NodeTable.is(nodesBefore) && NodeTable.is(root.nodes)) keepLastQueriedRows(nodesBefore, root.nodes);
      const changedUnderRowKeys = changedUnderRowKeysIn(nodesBefore, root.nodes, updatedLevelsUnder.keys());
      for (const path of rootPaths) report(path, changedUnderRowKeys);
    },

    updateRows(path, updates) {
      const nodes = nodesAt(path);
      if (nodes === PARENT_GONE) throw new Error(`updateRows: no row above ${LevelPath.levelName(path)} at this path`);
      if (!NodeTable.is(nodes))
        throw new Error(`updateRows: the grid cannot show what was given for ${LevelPath.levelName(path)}`);
      const updated = NodeTable.update(nodes, updates);
      if (!updated.ok) throw new Error(`updateRows: ${updated.problem}`);
      storeUpdates(path, nodes, updated.table, updates);
    },

    commit(path, operations) {
      const nodes = nodesAt(path);
      if (!NodeTable.is(nodes))
        return operations.map(() => refusedAs(`${LevelPath.levelName(path)} has no rows at this path`));
      const replacedNodes = new Map<RowKey, RowNode>();
      const updatesByOperation = operations.map((operation) => {
        const update = updateOf(path, nodes, replacedNodes, operation);
        if (update?.kind === "replace") replacedNodes.set(update.node.rowKey, update.node);
        return update;
      });

      // Make one update of the table for the whole commit, because each update that adds or removes a row copies the level's order.
      if (updatesByOperation.every((update) => update !== undefined)) {
        const updated = NodeTable.update(nodes, updatesByOperation);
        if (updated.ok) {
          storeUpdates(path, nodes, updated.table, updatesByOperation);
          return operations.map((operation, index) => savedAs(operation, updatesByOperation[index]));
        }
      }

      // Some operation is refused, so make them one by one to find out which.
      let table = nodes;
      const updates: NodeUpdate[] = [];
      const results = operations.map((operation, index) => {
        const update = updatesByOperation[index];
        if (!update) return refusedAs(NO_SUCH_ROW);
        const updated = NodeTable.update(table, [update]);
        if (!updated.ok) return refusedAs(updated.problem);
        table = updated.table;
        updates.push(update);
        return savedAs(operation, update);
      });
      if (updates.length > 0) storeUpdates(path, nodes, table, updates);
      return results;
    },
  };
}

// Weak cache mapping each host array to its `NodeTable` while any grid or
// `UpdatedLevel` still holds a reference to that table, so multiple readers
// share one table and it is garbage-collected after the level closes.
const tableByList = new WeakMap<object, WeakRef<NodeTable>>();

/** Builds or reuses the `NodeTable` for `given`, or returns `given` unchanged when validation fails so the grid reports the error. */
function nodesOf(given: unknown, previous?: NodeTable): unknown {
  if (!Array.isArray(given)) return given;
  const known = tableByList.get(given)?.deref();
  if (known) return known;
  const made = NodeTable.create(given, { previous });
  if (!made.ok) return given;
  tableByList.set(given, new WeakRef(made.table));
  return made.table;
}

/** Creates the rule that includes the rows `filter` matches and sorts by each entry of `sort` in turn. */
function createArrangementRule({ sort = [], filter }: Query, columns: readonly QueryColumn[]): ArrangementRule {
  const isMatch = filter && createFilterPredicate(filter, columns);
  const comparators = sort.flatMap((descriptor) => createNodeComparators(descriptor, columns));
  return {
    isIncluded: isMatch && ((node) => isMatch(node.values)),
    compare:
      comparators.length === 0
        ? undefined
        : comparators.reduce((compareFirst, compareNext) => (a, b) => compareFirst(a, b) || compareNext(a, b)),
  };
}

/** Creates one comparator for each field that a sort by `colId` reads: the column's `sortKeys`, or its own value. */
function createNodeComparators(
  { colId, direction }: SortDescriptor,
  columns: readonly QueryColumn[],
): readonly ((a: RowNode, b: RowNode) => number)[] {
  const column = columns.find(({ id }) => id === colId);
  const sortKeys = column?.sortKeys ?? (column?.compare && [{ field: colId, compare: column.compare }]);
  if (!sortKeys?.length) {
    throw new Error(`Column "${colId}": a sort is on it, but no column of that id has a \`compare\` or \`sortKeys\`.`);
  }
  return sortKeys.map(({ field, compare }) =>
    direction === "ascending"
      ? (a, b) => compare(a.values[field], b.values[field])
      : (a, b) => compare(b.values[field], a.values[field]),
  );
}

const NO_SUCH_ROW = "no row has this rowKey";

/** Builds the `"saved"` `CommitResult` for `operation`, returning the new node for inserts and updated values for cell sets. */
function savedAs(operation: CommitOperation, update: NodeUpdate): CommitResult {
  if (update.kind === "remove") return { kind: "saved" };
  return {
    kind: "saved",
    value: operation.kind === "insert" ? { node: update.node } : { values: update.node.values },
  };
}

function refusedAs(problem: string): CommitResult {
  return { kind: "refused", reason: new Error(problem) };
}

function createUpdatedLevel(given: unknown, nodes: unknown): UpdatedLevel {
  return { given, nodes, updatedLevelsUnder: new Map() };
}

/** Returns the row with `rowKey` from `nodes`, or `undefined` if `nodes` is not a valid `NodeTable` or lacks that key. */
function findNodeByKey(nodes: unknown, rowKey: RowKey): RowNode | undefined {
  return NodeTable.is(nodes) ? NodeTable.byKey(nodes, rowKey) : undefined;
}

/**
 * Returns the keys of rows in `after` whose `childLevels` differ from `before`
 * (combined with `updatedKeys` whose stored updates were cleared), or `"all"`
 * if `before` was invalid or more than `MAX_NAMED_ROWS` rows changed.
 */
function changedUnderRowKeysIn(before: unknown, after: unknown, updatedKeys: Iterable<RowKey>): SomeRows<RowKey> {
  // The grid rejects invalid `after` data and keeps its previous rows, so no child levels need invalidation.
  if (!NodeTable.is(after)) return [];
  if (!NodeTable.is(before)) return "all";
  const changed = new Set(updatedKeys);
  // Tracks the expected index in `before` for sequential runs so unchanged slices avoid map lookups.
  let expectedPosition = 0;
  for (let position = 0; position < NodeTable.count(after); position++) {
    if (changed.size > MAX_NAMED_ROWS) return "all";
    const node = NodeTable.at(after, position)!;
    const inPlace = NodeTable.at(before, expectedPosition);
    if (node === inPlace) {
      expectedPosition++;
      continue;
    }
    const positionBefore =
      inPlace?.rowKey === node.rowKey ? expectedPosition : NodeTable.positionOf(before, node.rowKey);
    if (positionBefore !== -1) expectedPosition = positionBefore + 1;
    if (!hasSameChildLevels(NodeTable.at(before, positionBefore), node)) changed.add(node.rowKey);
  }
  return [...changed];
}

/** Returns `true` when `before` existed and every child-level entry on `after` has the same reference as on `before`. */
function hasSameChildLevels(before: RowNode | undefined, after: RowNode): boolean {
  if (!before) return false;
  const [childLevelsBefore, childLevelsAfter] = [before.childLevels, after.childLevels];
  return (
    childLevelsBefore === childLevelsAfter ||
    Object.keys({ ...childLevelsBefore, ...childLevelsAfter }).every(
      (levelName) => childLevelsBefore?.[levelName] === childLevelsAfter?.[levelName],
    )
  );
}
