// A data source over rows the host gives it, with the rows of each child level
// in their parent row's `childLevels`. It answers every fetch at once.
//
// The rows of a level are those of the list the host gave for it, with the
// host's updates since, until the host gives another list. Updates are kept apart
// from what the host gave, so one changes the level it is made to and nothing above it.
//
// It does not know which levels a grid has open: it says where its rows
// changed, and each grid fetches what it has open there.

import { NodeTable } from "../node-table";
import { LevelPath, type NodeUpdate, type OutsideRowsChange, type RowKey, type RowNode } from "../shared";
import type { DataSource } from "./types";

export type InMemoryDataSource = DataSource & {
  /**
   * Puts `nodes` in place of all the rows, at every depth, and of every update.
   * Keep the objects of the rows that did not change: a level under a row is
   * fetched again when it was given another list, and a row is drawn again when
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

export function createInMemoryDataSource(nodes: readonly RowNode[]): InMemoryDataSource {
  let root = createUpdatedLevel(nodes, nodesOf(nodes));
  /** The root as each grid names it, which is how `replaceRows` can say where the rows changed. */
  const rootPaths = new Set<LevelPath>();
  const listeners = new Set<(change: OutsideRowsChange) => void>();
  const listByOnlyChild = new WeakMap<object, readonly unknown[]>();

  // -- Reading --

  function nodesAt(path: LevelPath): unknown {
    const updated = updatedLevelAt(path);
    if (updated) return updated.nodes;
    const { parent, parentRowKey, childLevelName } = LevelPath.parent(path)!;
    return nodesOf(childNodes(nodeWithKey(nodesAt(parent), parentRowKey), childLevelName));
  }

  function updatedLevelAt(path: LevelPath): UpdatedLevel | undefined {
    const above = LevelPath.parent(path);
    if (above === null) return root;
    return updatedLevelAt(above.parent)?.updatedLevelsUnder.get(above.parentRowKey)?.get(above.childLevelName);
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
    const { parent, parentRowKey, childLevelName } = LevelPath.parent(path)!;
    const { updatedLevelsUnder, nodes } = ensureUpdatedLevelAt(parent);
    const given = childNodes(nodeWithKey(nodes, parentRowKey), childLevelName);
    const level = createUpdatedLevel(given, nodesOf(given));
    updatedLevelsUnder.set(parentRowKey, (updatedLevelsUnder.get(parentRowKey) ?? new Map()).set(childLevelName, level));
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

  function report(path: LevelPath, changedUnder: readonly RowKey[] | "all"): void {
    const change = changedUnder.length === 0 ? { path } : { path, changedUnder };
    for (const listener of [...listeners]) listener(change);
  }

  return {
    level(path) {
      if (LevelPath.parent(path) === null) rootPaths.add(path);
      return {
        fetch() {
          const nodes = nodesAt(path);
          return { nodes: nodes === PARENT_GONE ? NO_NODES : (nodes as NodeTable | readonly RowNode[]) };
        },
      };
    },

    subscribeRowsChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    replaceRows(nodes) {
      const { nodes: nodesBefore, updatedLevelsUnder } = root;
      root = createUpdatedLevel(nodes, nodesOf(nodes, NodeTable.isNodeTable(nodesBefore) ? nodesBefore : undefined));
      if (root.nodes === nodesBefore && updatedLevelsUnder.size === 0) return;
      const changedUnder = changedChildLevelsIn(nodesBefore, root.nodes, updatedLevelsUnder.keys());
      for (const path of rootPaths) report(path, changedUnder);
    },

    updateRows(path, updates) {
      const nodes = nodesAt(path);
      if (nodes === PARENT_GONE) throw new Error(`updateRows: no row above ${LevelPath.levelName(path)} at this path`);
      if (!NodeTable.isNodeTable(nodes)) throw new Error(`updateRows: the grid cannot show what was given for ${LevelPath.levelName(path)}`);
      const updated = NodeTable.updateNodes(nodes, updates);
      if (!updated.ok) throw new Error(`updateRows: ${updated.problem}`);
      const level = ensureUpdatedLevelAt(path);
      level.nodes = updated.table;

      const nodesAfter = new Map(
        updates.map((update) => (update.do === "remove" ? [update.rowKey, undefined] : [update.node.rowKey, update.node])),
      );
      const changedUnder: RowKey[] = [];
      nodesAfter.forEach((node, rowKey) => {
        dropEndedUpdates(level, rowKey, node);
        if (node && !hasSameChildLevels(nodeWithKey(nodes, rowKey), node)) changedUnder.push(rowKey);
      });
      report(path, changedUnder);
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

function createUpdatedLevel(given: unknown, nodes: unknown): UpdatedLevel {
  return { given, nodes, updatedLevelsUnder: new Map() };
}

function nodeWithKey(nodes: unknown, rowKey: RowKey): RowNode | undefined {
  return NodeTable.isNodeTable(nodes) ? NodeTable.nodeAt(nodes, NodeTable.positionOf(nodes, rowKey)) : undefined;
}

/**
 * The rows of `after` with other child-level lists than in `before`, and those of
 * `updatedKeys`, whose updates have ended.
 */
function changedChildLevelsIn(before: unknown, after: unknown, updatedKeys: Iterable<RowKey>): readonly RowKey[] | "all" {
  // The grid refuses what no table can be made of, and goes on showing the rows it has.
  if (!NodeTable.isNodeTable(after)) return [];
  if (!NodeTable.isNodeTable(before)) return "all";
  const changed = new Set(updatedKeys);
  /** Where the next row was, unless it moved: just after the one before it. */
  let expected = 0;
  for (let position = 0; position < NodeTable.nodeCount(after); position++) {
    if (changed.size > MAX_NAMED_ROWS) return "all";
    const node = NodeTable.nodeAt(after, position)!;
    const inPlace = NodeTable.nodeAt(before, expected);
    if (node === inPlace) {
      expected++;
      continue;
    }
    const positionBefore = inPlace?.rowKey === node.rowKey ? expected : NodeTable.positionOf(before, node.rowKey);
    if (positionBefore !== -1) expected = positionBefore + 1;
    if (!hasSameChildLevels(NodeTable.nodeAt(before, positionBefore), node)) changed.add(node.rowKey);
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
