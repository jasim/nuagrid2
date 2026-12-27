// A data source over rows the host gives it, with the rows of each child level
// in their parent row's `childLevels`. It answers every fetch at once.
//
// The rows of a level are those of the list the host gave for it, with the
// host's updates since, until the host gives another list. Updates are kept apart
// from what the host gave, so one changes the level it is made to and nothing above it.
//
// It is its own server: it gives a new row that a grid saves its key.
//
// It does not know which levels a grid has open: it says where its rows
// changed, and each grid fetches what it has open there. That includes the grid
// whose own save changed them, so its order, totals and filter follow a save.

import { NodeTable } from "../node-table";
import {
  LevelPath,
  type CommitOperation,
  type CommitResult,
  type NodeUpdate,
  type OutsideRowsChange,
  type RowKey,
  type RowNode,
  type SomeRows,
} from "../shared";
import type { DataSource, FetchAnswer } from "./types";

export type InMemoryDataSource = Omit<DataSource, "fetch" | "commit"> & {
  /**
   * The rows of the level as they are now, at once. A host whose rows are a tree
   * or in groups lays them out in a `fetch` of its own around this one
   * (`layOutByParentKey`, `layOutByGroups`).
   */
  fetch(request: { readonly path: LevelPath }, signal?: AbortSignal): FetchAnswer;
  /**
   * Makes each change that can be made to the rows of the level, and refuses the
   * others: a set or a remove of a row that is not there, or an insert for which
   * `createRowKey` gave a key that is taken. A new row goes to the level's end.
   * A remove takes the one row it names: the source knows no parents, so the rows
   * that a host lays out under it stay, and a host that wants them gone names them too.
   */
  commit(path: LevelPath, operations: readonly CommitOperation[]): readonly CommitResult[];
  /**
   * Puts `nodes` in place of all the rows, at every depth, and of every update.
   * Keep the objects of the rows that did not change: a level under a row is
   * fetched again when it was given another list, and a row is replaced when
   * it is another object. So never change a row or a list in place: make a new one,
   * and a new one of each row and list above it.
   */
  replaceRows(nodes: readonly RowNode[]): void;
  /**
   * Changes some rows of the level at `path`, open or not. The lists the host
   * gave stay as they are, and so does every other level.
   * The rows under a row that is replaced stay too, with their updates, unless the
   * new node gives them another list. Throws, and changes nothing, when an update
   * cannot be made or the level's parent row is not there.
   */
  updateRows(path: LevelPath, updates: readonly NodeUpdate[]): void;
};

export type InMemoryDataSourceOptions = {
  /**
   * The key of a new row that a grid saves in the level at `path`, with the
   * `values` it was given. Left out, the source counts keys of its own.
   */
  readonly createRowKey?: (path: LevelPath, values: RowNode["values"]) => RowKey;
};

const NO_NODES: readonly RowNode[] = [];
/** In place of the rows of a level whose parent row is not there. */
const PARENT_GONE = Symbol("parent gone");
/** Past this many rows with other child-level lists, it says "all": naming each would cost more than the grid saves. */
const MAX_NAMED_ROWS = 1000;

/** A level that was updated, or that has one under it; or the root. */
type UpdatedLevel = {
  /** What the host gave for it, which the grid checks. Its updates stand until this is something else. */
  given: unknown;
  /** Its rows as they are now, with the updates since; or `given`, when no table can be made of it. */
  nodes: unknown;
  /** By the key of the row they are under, then by level name. */
  readonly updatedLevelsUnder: Map<RowKey, Map<string, UpdatedLevel>>;
};

export function createInMemoryDataSource(
  nodes: readonly RowNode[],
  { createRowKey }: InMemoryDataSourceOptions = {},
): InMemoryDataSource {
  let root = createUpdatedLevel(nodes, nodesOf(nodes));
  /** The root as each grid names it, which is how `replaceRows` can say where the rows changed. */
  const rootPaths = new Set<LevelPath>();
  const listeners = new Set<(change: OutsideRowsChange) => void>();
  const listByOnlyChild = new WeakMap<object, readonly unknown[]>();
  let lastRowKeyNumber = 0;

  // -- Reading --

  function nodesAt(path: LevelPath): unknown {
    const updated = updatedLevelAt(path);
    if (updated) return updated.nodes;
    const { parentPath, parentRowKey, childLevelName } = LevelPath.parent(path)!;
    return nodesOf(childNodes(nodeWithKey(nodesAt(parentPath), parentRowKey), childLevelName));
  }

  function updatedLevelAt(path: LevelPath): UpdatedLevel | undefined {
    const above = LevelPath.parent(path);
    if (above === null) return root;
    return updatedLevelAt(above.parentPath)?.updatedLevelsUnder.get(above.parentRowKey)?.get(above.childLevelName);
  }

  /** What the host put for a child level in its parent row, or `PARENT_GONE` without one. */
  function childNodes(parentNode: RowNode | undefined, childLevelName: string): unknown {
    if (!parentNode) return PARENT_GONE;
    const entry: unknown = parentNode.childLevels?.[childLevelName];
    if (entry === undefined) return NO_NODES;
    return typeof entry === "object" && entry !== null && !Array.isArray(entry) ? listOf(entry) : entry;
  }

  /** A single child may be given without a list around it. It gets the same one each time. */
  function listOf(onlyChild: object): readonly unknown[] {
    const list = listByOnlyChild.get(onlyChild) ?? [onlyChild];
    listByOnlyChild.set(onlyChild, list);
    return list;
  }

  // -- Updating --

  /** The level at `path`, whose parent row is there, with a place to keep its updates. */
  function ensureUpdatedLevelAt(path: LevelPath): UpdatedLevel {
    const known = updatedLevelAt(path);
    if (known) return known;
    const { parentPath, parentRowKey, childLevelName } = LevelPath.parent(path)!;
    const { updatedLevelsUnder, nodes } = ensureUpdatedLevelAt(parentPath);
    const given = childNodes(nodeWithKey(nodes, parentRowKey), childLevelName);
    const level = createUpdatedLevel(given, nodesOf(given));
    updatedLevelsUnder.set(
      parentRowKey,
      (updatedLevelsUnder.get(parentRowKey) ?? new Map()).set(childLevelName, level),
    );
    return level;
  }

  /**
   * Drops the updates under a row of a level, which may have gone or been given
   * other child-level lists, wherever the host did not give the same list as before.
   */
  function dropEndedUpdates({ updatedLevelsUnder }: UpdatedLevel, rowKey: RowKey, node: RowNode | undefined): void {
    const levels = updatedLevelsUnder.get(rowKey);
    levels?.forEach((level, levelName) => {
      const given = childNodes(node, levelName);
      if (given === level.given) return;
      level.given = given;
      level.nodes = nodesOf(given);
      for (const each of level.updatedLevelsUnder.keys()) dropEndedUpdates(level, each, nodeWithKey(level.nodes, each));
      if (level.updatedLevelsUnder.size === 0) levels.delete(levelName);
    });
    if (levels?.size === 0) updatedLevelsUnder.delete(rowKey);
  }

  /** The next key of its own for a new row that no row of `table` has. A host may have given a row one of that form. */
  function createNextRowKey(table: NodeTable): RowKey {
    let rowKey: RowKey;
    do rowKey = `new-${++lastRowKeyNumber}`;
    while (NodeTable.positionOf(table, rowKey) !== -1);
    return rowKey;
  }

  /** What `operation` does to `table`, the rows of the level at `path`, or undefined for a set of a row that is not there. */
  function updateOf(path: LevelPath, table: NodeTable, operation: CommitOperation): NodeUpdate | undefined {
    switch (operation.kind) {
      case "set": {
        const node = NodeTable.byKey(table, operation.rowKey);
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

  /** Puts `after`, which `updates` made of `before`, in place of the rows of the level at `path`, and says so. */
  function storeUpdates(path: LevelPath, before: NodeTable, after: NodeTable, updates: readonly NodeUpdate[]): void {
    const level = ensureUpdatedLevelAt(path);
    level.nodes = after;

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
    fetch({ path }) {
      if (LevelPath.parent(path) === null) rootPaths.add(path);
      const nodes = nodesAt(path);
      return { nodes: nodes === PARENT_GONE ? NO_NODES : (nodes as NodeTable | readonly RowNode[]) };
    },

    subscribeRowsChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    replaceRows(nodes) {
      const { nodes: nodesBefore, updatedLevelsUnder } = root;
      root = createUpdatedLevel(nodes, nodesOf(nodes, NodeTable.is(nodesBefore) ? nodesBefore : undefined));
      if (root.nodes === nodesBefore && updatedLevelsUnder.size === 0) return;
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
      let table = nodes;
      const updates: NodeUpdate[] = [];
      const results = operations.map((operation) => {
        const update = updateOf(path, table, operation);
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

/**
 * The table made of each list the host gave, for as long as a grid or an updated
 * level holds it. So all who read a level share one, and it goes when it closes.
 */
const tableByList = new WeakMap<object, WeakRef<NodeTable>>();

/** The table of what the host gave; or that as it is, for the grid to find what is wrong with it and say where. */
function nodesOf(given: unknown, previous?: NodeTable): unknown {
  if (!Array.isArray(given)) return given;
  const known = tableByList.get(given)?.deref();
  if (known) return known;
  const made = NodeTable.create(given, { previous });
  if (!made.ok) return given;
  tableByList.set(given, new WeakRef(made.table));
  return made.table;
}

const NO_SUCH_ROW = "no row has this rowKey";

/** The answer to `operation`, which `update` saved: the values of the row it set, or the new row. */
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

/** The row with `rowKey` among the rows of a level, which are none when no table could be made of what the host gave. */
function nodeWithKey(nodes: unknown, rowKey: RowKey): RowNode | undefined {
  return NodeTable.is(nodes) ? NodeTable.byKey(nodes, rowKey) : undefined;
}

/**
 * The rows of `after` with other child-level lists than in `before`, and those of
 * `updatedKeys`, whose updates have ended.
 */
function changedUnderRowKeysIn(before: unknown, after: unknown, updatedKeys: Iterable<RowKey>): SomeRows<RowKey> {
  // The grid refuses what no table can be made of, and goes on showing the rows it has.
  if (!NodeTable.is(after)) return [];
  if (!NodeTable.is(before)) return "all";
  const changed = new Set(updatedKeys);
  /** Where the next row was, unless it moved: just after the one before it. */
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

/** False for a row that was not there before, which the grid has to be told of too. */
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
