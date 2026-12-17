// The rows of a table as they are shown: sorted, filtered, or both. An
// arrangement keeps the table it was made from, so there is no order apart from
// its rows that could be given to others, and the rows it leaves out are still
// there.
//
// Laws, which `node-arrangement.fc.test.ts` checks against a plain array:
// - `rearrange(any, table)` shows what `arrange(table, rule)` does. Only the
//   cost differs.
// - `withTable(any, table)` shows the rows of `table` where `arrange` would put
//   them if those that only have other values still had the ones they were
//   last placed by.
//
// What makes both cost little is that a row keeps its slot for as long as it
// is there, so the rows that changed are found by comparing slots, and the rest
// stand in the same order as before. That they do is checked, not assumed.

import type { TreeNode } from "../shared";
import { NodeStorage, type Slot } from "./node-storage";
import type { NodeTable } from "./node-table";
import { hasSamePlace } from "./same-place";

/**
 * Which rows are shown, and in what order. Pass the same one for as long as it
 * means the same. Its functions must depend on nothing but the nodes.
 *
 * Summary rows are always shown. Under `compare`, those above every other row
 * stay there, and the rest go below.
 */
export type ArrangementRule = {
  /** Left out, every row is shown. */
  readonly isShown?: (node: TreeNode) => boolean;
  /**
   * Left out, rows stand as in the table, and so do those it finds equal. It must
   * be consistent: when a comes before b and b before c, a comes before c. If it
   * is not, each row is still shown once, but where is not certain.
   */
  readonly compare?: (a: TreeNode, b: TreeNode) => number;
};

declare const nodeArrangementBrand: unique symbol;

/** Only the functions here make one. It is read as a table is, with `nodeAt` and the others. */
export type NodeArrangement = { readonly [nodeArrangementBrand]: true };

class Arrangement {
  constructor(
    readonly rule: ArrangementRule,
    readonly table: NodeStorage,
    /** `table`, with each row that holds its place as it was when it was placed. The order is that of these. */
    readonly placedBy: NodeStorage,
    readonly shown: NodeStorage,
  ) {}
}

const partsOf = (arrangement: NodeArrangement) => arrangement as unknown as Arrangement;

/** `slotOrder` is where the rule puts the rows of `placedBy`, which has the slots of `table`. */
function arrangementOf(rule: ArrangementRule, table: NodeStorage, placedBy: NodeStorage, slotOrder: Uint32Array | null): NodeArrangement {
  return new Arrangement(rule, table, placedBy, table.withSlotOrder(slotOrder)) as unknown as NodeArrangement;
}

export function isNodeArrangement(value: unknown): value is NodeArrangement {
  return value instanceof Arrangement;
}

/** The rows an arrangement shows, or null for what is not one. */
export function shownStorage(value: unknown): NodeStorage | null {
  return value instanceof Arrangement ? value.shown : null;
}

/** The rows of `table` as `rule` shows them. Goes through every row, and sorts them. */
export function arrange(table: NodeTable, rule: ArrangementRule): NodeArrangement {
  const storage = table as unknown as NodeStorage;
  return arrangementOf(rule, storage, storage, slotOrderOf(storage, rule));
}

/** The rows of `table`, a later version, each placed by the values it has now. */
export function rearrange(arrangement: NodeArrangement, table: NodeTable): NodeArrangement {
  const { rule, table: tableBefore, placedBy: placedByBefore, shown } = partsOf(arrangement);
  const storage = table as unknown as NodeStorage;
  if (storage === tableBefore && storage === placedByBefore) return arrangement;
  return arrangementOf(rule, storage, storage, slotOrderAfter(placedByBefore, shown.slotOrder, storage, rule));
}

/**
 * The rows of `table`, a later version, where a row with other values holds its
 * place, shown or not, until `rearrange`. So a row does not go from under the
 * hand that edits it. New rows are placed, and rows that went are gone.
 */
export function withTable(arrangement: NodeArrangement, table: NodeTable): NodeArrangement {
  const { rule, table: tableBefore, placedBy: placedByBefore, shown } = partsOf(arrangement);
  const storage = table as unknown as NodeStorage;
  if (storage === tableBefore) return arrangement;
  const placedBy = storage.withHeldNodes(tableBefore, placedByBefore, (node) => {
    const slot = tableBefore.slotOf(node.rowKey);
    return slot !== undefined && hasSamePlace(tableBefore.nodeIn(slot)!, node) ? placedByBefore.nodeIn(slot)! : node;
  });
  return arrangementOf(rule, storage, placedBy, slotOrderAfter(placedByBefore, shown.slotOrder, placedBy, rule));
}

// -- Placing rows --

/** Placing a row costs more than its share of a sort, but a sort of few rows costs little either way. */
const MOST_PLACED_IN_FEW_ROWS = 16;

const isSummary = (node: TreeNode) => node.kind === "summary";

function slotOrderOf(table: NodeStorage, { isShown, compare }: ArrangementRule): Uint32Array | null {
  if (!isShown && !compare) return table.slotOrder;
  const nodes: TreeNode[] = [];
  table.scan((some) => void nodes.push(...some), 0, table.count);
  const shown: number[] = [];
  for (let position = 0; position < nodes.length; position++) {
    if (!isShown || isSummary(nodes[position]) || isShown(nodes[position])) shown.push(position);
  }
  let positions = shown;
  if (compare) {
    const top = summariesOnTop(table);
    const below: number[] = [];
    const sorted: number[] = [];
    for (const position of shown) if (position >= top) (isSummary(nodes[position]) ? below : sorted).push(position);
    sorted.sort((a, b) => compare(nodes[a], nodes[b]) || a - b);
    positions = shown.slice(0, top).concat(sorted, below);
  }
  return Uint32Array.from(positions, (position) => table.slotAt(position));
}

/** How many summary rows stand above every other row. */
function summariesOnTop(table: NodeStorage): number {
  let count = 0;
  while (count < table.count && isSummary(table.nodeAt(count)!)) count++;
  return count;
}

/**
 * What `slotOrderOf(after, rule)` would list, from what it listed for `before`.
 * The same object when the order is the same, though a row may have other values.
 */
function slotOrderAfter(before: NodeStorage, slotOrder: Uint32Array | null, after: NodeStorage, rule: ArrangementRule): Uint32Array | null {
  if (slotOrder === null || (!rule.isShown && !rule.compare)) return slotOrderOf(after, rule);
  const withChanged = slotOrderWithChanged(before, slotOrder, after, rule);
  if (withChanged !== null) return withChanged;
  const next = slotOrderOf(after, rule)!;
  return isSameOrder(slotOrder, next) ? slotOrder : next;
}

function isSameOrder(before: Uint32Array, after: Uint32Array): boolean {
  if (before.length !== after.length) return false;
  for (let position = 0; position < after.length; position++) if (before[position] !== after[position]) return false;
  return true;
}

/** Puts only the rows that changed in their places. Null when the rest may have moved too, or when a sort would cost less. */
function slotOrderWithChanged(before: NodeStorage, slotOrder: Uint32Array, after: NodeStorage, rule: ArrangementRule): Uint32Array | null {
  const changed = after.slotsChangedSince(before, MOST_PLACED_IN_FEW_ROWS + (after.count >> 3));
  if (changed === null) return null;
  const isChanged = new Set(changed);
  if (!keepsOrder(before, after, isChanged)) return null;

  let compareSlots = (a: Slot, b: Slot) => after.positionOfSlot(a) - after.positionOfSlot(b);
  const { isShown, compare } = rule;
  if (compare) {
    const top = summariesOnTop(after);
    if (!keepsTop(before, after, top, isChanged)) return null;
    const comparePositions = compareSlots;
    const partOf = (slot: Slot) => (!isSummary(after.nodeIn(slot)!) ? 1 : after.positionOfSlot(slot) < top ? 0 : 2);
    compareSlots = (a, b) => {
      const [partOfA, partOfB] = [partOf(a), partOf(b)];
      if (partOfA !== partOfB) return partOfA - partOfB;
      return (partOfA === 1 && compare(after.nodeIn(a)!, after.nodeIn(b)!)) || comparePositions(a, b);
    };
  }

  const shownBefore = after.withSlotOrder(slotOrder);
  const leaving = changed.map((slot) => shownBefore.positionOfSlot(slot)).filter((position) => position >= 0).sort((a, b) => a - b);
  const arriving = changed.filter((slot) => {
    const node = after.nodeIn(slot);
    return node && (!isShown || isSummary(node) || isShown(node));
  });
  // Most changes of values move nothing, and are then told by the rows beside them.
  const isArriving = new Set(arriving);
  const isShownNow = (slot: Slot) => !isChanged.has(slot) || isArriving.has(slot);
  if (leaving.length === arriving.length && leaving.every((position) => isInPlace(slotOrder, position, isShownNow, compareSlots))) {
    return slotOrder;
  }

  const staying = new Uint32Array(slotOrder.length - leaving.length);
  let copiedTo = 0;
  leaving.forEach((position, index) => {
    staying.set(slotOrder.subarray(copiedTo, position), copiedTo - index);
    copiedTo = position + 1;
  });
  staying.set(slotOrder.subarray(copiedTo), copiedTo - leaving.length);

  arriving.sort(compareSlots);
  const next = new Uint32Array(staying.length + arriving.length);
  let placedTo = 0;
  arriving.forEach((slot, index) => {
    const at = firstAfter(staying, slot, placedTo, compareSlots);
    next.set(staying.subarray(placedTo, at), placedTo + index);
    next[at + index] = slot;
    placedTo = at;
  });
  next.set(staying.subarray(placedTo), placedTo + arriving.length);
  return next;
}

/** Whether the rows that did not change stand in the same order in both tables. They do not when both were made from a third. */
function keepsOrder(before: NodeStorage, after: NodeStorage, isChanged: ReadonlySet<Slot>): boolean {
  if (before.slotOrder === after.slotOrder) return true;
  let [positionBefore, position] = [0, 0];
  while (positionBefore < before.count || position < after.count) {
    const slotBefore = positionBefore < before.count ? before.slotAt(positionBefore) : null;
    const slot = position < after.count ? after.slotAt(position) : null;
    if (slotBefore === slot) {
      positionBefore++;
      position++;
    } else if (slotBefore !== null && isChanged.has(slotBefore)) positionBefore++;
    else if (slot !== null && isChanged.has(slot)) position++;
    else return false;
  }
  return true;
}

/** Whether the summary rows that did not change are on top in both tables, or in neither. */
function keepsTop(before: NodeStorage, after: NodeStorage, top: number, isChanged: ReadonlySet<Slot>): boolean {
  const topBefore = summariesOnTop(before);
  const unchangedIn = (table: NodeStorage, count: number) => {
    let unchanged = 0;
    for (let position = 0; position < count; position++) if (!isChanged.has(table.slotAt(position))) unchanged++;
    return unchanged;
  };
  return unchangedIn(before, topBefore) === unchangedIn(after, top);
}

/** Whether the row at `position` is still shown, and between the rows beside it. */
function isInPlace(
  slotOrder: Uint32Array,
  position: number,
  isShownNow: (slot: Slot) => boolean,
  compareSlots: (a: Slot, b: Slot) => number,
): boolean {
  const slot = slotOrder[position];
  if (!isShownNow(slot)) return false;
  return [position - 1, position + 1].every((at) => {
    if (at < 0 || at >= slotOrder.length) return true;
    return isShownNow(slotOrder[at]) && compareSlots(slotOrder[at], slot) * (at - position) > 0;
  });
}

/** The first position from `from` on whose slot comes after `slot`. */
function firstAfter(slots: Uint32Array, slot: Slot, from: number, compareSlots: (a: Slot, b: Slot) => number): number {
  let [low, high] = [from, slots.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (compareSlots(slots[middle], slot) > 0) high = middle;
    else low = middle + 1;
  }
  return low;
}
