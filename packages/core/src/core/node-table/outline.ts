// Depth-based outline queries and collapsed-row filtering over a `NodeTable`
// or `NodeArrangement`.
//
// Rows sit in one flat order with a non-negative `depth` on each node:
//
//   Assets            0
//     Cash            1
//       Petty cash    2
//     Equipment       1
//   Income            0
//
// Both trees and grouped rows follow one rule: every consecutive row deeper
// than a given row is under it, and collapsing a row hides all of those deeper
// rows. This module does not validate depth gaps (a row two levels deeper than
// the preceding row is still treated as nested under it). Hidden rows are
// omitted by building a new `slotOrder` over the same `NodeStorage` without
// copying any `RowNode` objects.

import { depthOf, type RowNode } from "../shared";
import type { NodeArrangement } from "./node-arrangement";
import { storageOf, asNodeTable } from "./node-storage";
import type { NodeTable } from "./node-table";

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when the row at `position` has a deeper row immediately below it. */
export function hasNodesUnder(nodes: NodeTable | NodeArrangement, position: number): boolean {
  const storage = storageOf(nodes);
  const node = storage.nodeAt(position);
  const next = storage.nodeAt(position + 1);
  return node !== undefined && next !== undefined && depthOf(next) > depthOf(node);
}

/** Returns the ancestor `RowNode`s enclosing the row at `position`, nearest first, stopping once depth `0` is reached. */
export function nodesAbove(nodes: NodeTable | NodeArrangement, position: number): readonly RowNode[] {
  const storage = storageOf(nodes);
  const above: RowNode[] = [];
  let nearest = storage.nodeAt(position);
  for (let each = position - 1; nearest !== undefined && depthOf(nearest) > 0; each--) {
    const node = storage.nodeAt(each);
    if (node === undefined) break;
    if (depthOf(node) >= depthOf(nearest)) continue;
    nearest = node;
    above.push(node);
  }
  return above;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Returns a view of `nodes` with all descendants of collapsed rows removed, or
 * returns `nodes` itself if no rows are hidden. Calls `isExpanded` only on
 * visible rows that have deeper rows immediately below them. Runs in one `O(n)`
 * pass over `nodes`.
 */
export function withoutNodesUnderCollapsed(
  nodes: NodeTable | NodeArrangement,
  isExpanded: (node: RowNode) => boolean,
): NodeTable | NodeArrangement {
  const storage = storageOf(nodes);
  const slotOrder = new Uint32Array(storage.count);
  let filledCount = 0;
  let position = 0;
  let node = storage.nodeAt(position);
  while (node !== undefined) {
    slotOrder[filledCount++] = storage.slotAt(position);
    let next = storage.nodeAt(++position);
    if (next !== undefined && depthOf(next) > depthOf(node) && !isExpanded(node)) {
      while (next !== undefined && depthOf(next) > depthOf(node)) next = storage.nodeAt(++position);
    }
    node = next;
  }
  return filledCount === storage.count ? nodes : asNodeTable(storage.withSlotOrder(slotOrder.slice(0, filledCount)));
}

/**
 * Reuses the collapsed-row `slotOrder` from `listedBefore` onto `nodes` after
 * a value-only update from `before`, without scanning rows. Returns `null` if
 * `nodes` and `before` do not have matching slots at every position (for
 * example when a data source rebuilt its table from scratch), signaling the
 * caller to fall back to `withoutNodesUnderCollapsed`.
 */
export function withSameNodesLeftOut(
  nodes: NodeTable | NodeArrangement,
  before: NodeTable | NodeArrangement,
  listedBefore: NodeTable | NodeArrangement,
): NodeTable | NodeArrangement | null {
  if (listedBefore === before) return nodes;
  const storage = storageOf(nodes);
  if (storage.firstMovedPositionSince(storageOf(before)) !== -1) return null;
  return asNodeTable(storage.withSlotOrder(storageOf(listedBefore).slotOrder));
}
