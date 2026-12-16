// A data source over rows the host holds: one tree, with the rows of each child
// level in their parent row's `children`. It answers every fetch at once.

import { pathEdges, type GridPath, type PathEdge, type RowKey, type TreeNode } from "../shared";
import type { DataSource } from "./types";

export type InMemoryDataSource = DataSource & {
  /**
   * Puts `rows` in place of all the rows, at every depth. Keep the objects of
   * the rows that did not change: only levels that were given another list are
   * fetched again, and only rows that are other objects are drawn again. So
   * never change a row or a list in place: make a new one, and a new one of
   * each row and list above it.
   */
  replaceRows(rows: readonly TreeNode[]): void;
};

/** An open level, and the rows it answered with last. */
type OpenLevel = { readonly path: GridPath; readonly edges: readonly PathEdge[]; answered: unknown };

const NO_ROWS: readonly TreeNode[] = [];
/** In place of the rows of a level whose parent row is not there. */
const PARENT_GONE = Symbol("parent gone");

export function createInMemoryDataSource(rows: readonly TreeNode[]): InMemoryDataSource {
  let rootRows = rows;
  const openLevels = new Set<OpenLevel>();
  const listeners = new Set<(path: GridPath) => void>();
  // The rows of a list by key, made when a level under one of them is read, so
  // that opening every row's levels does not search the list once for each.
  const nodesByKey = new WeakMap<readonly unknown[], ReadonlyMap<RowKey, TreeNode>>();

  /** What the host put at the end of `edges`, which the grid checks; or `PARENT_GONE`. */
  function rowsAt(edges: readonly PathEdge[]): unknown {
    let nodes: unknown = rootRows;
    for (const { rowKey, levelName } of edges) {
      const node = nodeWithKey(nodes, rowKey);
      if (!node) return PARENT_GONE;
      nodes = childRowsOf(node, levelName);
    }
    return nodes;
  }

  function nodeWithKey(nodes: unknown, key: RowKey): TreeNode | undefined {
    if (!Array.isArray(nodes)) return undefined;
    let byKey = nodesByKey.get(nodes);
    if (!byKey) {
      byKey = new Map(nodes.map((node: TreeNode | null | undefined) => [node?.rowKey, node] as [RowKey, TreeNode]));
      nodesByKey.set(nodes, byKey);
    }
    return byKey.get(key);
  }

  return {
    level(path) {
      const level: OpenLevel = { path, edges: pathEdges(path), answered: undefined };
      openLevels.add(level);
      return {
        fetch() {
          level.answered = rowsAt(level.edges);
          return { nodes: level.answered === PARENT_GONE ? NO_ROWS : (level.answered as readonly TreeNode[]) };
        },
        dispose: () => void openLevels.delete(level),
      };
    },

    subscribeRowsChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    replaceRows(next) {
      rootRows = next;
      // All of them are found before any is told: a listener opens and closes levels.
      const changed = new Set<GridPath>();
      for (const { path, edges, answered } of openLevels) {
        const now = rowsAt(edges);
        // A level whose parent row is gone closes once the grid has fetched the rows above it.
        if (now !== PARENT_GONE && now !== answered) changed.add(path);
      }
      for (const path of changed) for (const listener of [...listeners]) listener(path);
    },
  };
}

/** A single child may be given without a list around it. */
function childRowsOf(node: TreeNode, levelName: string): unknown {
  const entry = node.children?.[levelName];
  if (entry === undefined) return NO_ROWS;
  return typeof entry === "object" && entry !== null && !Array.isArray(entry) ? [entry] : entry;
}
