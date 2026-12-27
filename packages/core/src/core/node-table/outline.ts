// What the depths of a level's rows say. The rows stand in one flat order, and a
// row's `depth` says how far in it stands:
//
//   Assets            0
//     Cash            1
//       Petty cash    2
//     Equipment       1
//   Income            0
//
// One rule covers trees and groups: the deeper rows that follow a row are under
// it, and a collapsed row hides the rows under it. Any depths can follow one
// another, and whether they are true is for the data source to know: a row that
// stands two further in than the one before it is under that one, and that is all.
//
// Rows that are hidden are left out as an arrangement leaves rows out, with
// another slot order over the same storage, so no row is copied.

import { depthOf, type RowNode } from "../shared";
import type { NodeArrangement } from "./node-arrangement";
import { storageOf, asNodeTable } from "./node-storage";
import type { NodeTable } from "./node-table";

/** Whether the row at `position` has rows under it, that is, whether the next one is deeper. */
export function hasNodesUnder(nodes: NodeTable | NodeArrangement, position: number): boolean {
  const storage = storageOf(nodes);
  const node = storage.nodeAt(position);
  const next = storage.nodeAt(position + 1);
  return node !== undefined && next !== undefined && depthOf(next) > depthOf(node);
}

/** The rows that the row at `position` is under, nearest first. Goes up through the rows until one at the top. */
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

/**
 * `nodes` without the rows that a collapsed row hides, or `nodes` itself when none
 * is hidden. `isExpanded` is asked of each row that has rows under it and is not
 * hidden. This is the one pass over a level's rows that a collapse may cost.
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
 * `nodes` without the rows that `listedBefore` leaves out of `before`, where `nodes`
 * has the rows of `before` in the same places, some with other values. It goes
 * through no row, so a save of a cell costs the same however many are hidden. Null
 * when the two keep their rows in different slots, as when a data source has made
 * its table again from a list, and then the rows are to be gone through.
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
