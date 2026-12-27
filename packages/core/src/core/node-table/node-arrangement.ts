// The rows of a table that an arrangement includes: sorted, filtered, or both. An
// arrangement keeps the table it was made from, so there is no order apart from
// its rows that could be given to others, and the rows it leaves out are still
// there.
//
// Laws, which `node-arrangement.fc.test.ts` checks against a plain array:
// - `rearrange(any, table)` shows what `arrange(table, rule)` does. Only the
//   cost differs.
// - `withTableHoldingPlace(any, table)` shows the rows of `table` where
//   `arrange` would put them if those that only have other values still had the
//   ones they were last placed by.
//
// What makes both cost little is that a row keeps its slot for as long as it
// is there, so the rows that changed are found by comparing slots, and the rest
// stand in the same order as before. That they do is checked, not assumed.

import type { RowNode } from "../shared";
import { Arrangement, storageOf, type NodeStorage, type Slot } from "./node-storage";
import type { NodeTable } from "./node-table";
import { hasSameRowReference } from "./same-row-reference";

// ============================================================================
// Types
// ============================================================================

declare const nodeArrangementBrand: unique symbol;

/** Only the functions here make one. It is read as a table is, with `nodeAt` and the others. */
export type NodeArrangement = { readonly [nodeArrangementBrand]: true };

/**
 * Which rows are included, and in what order. Pass the same one for as long as it
 * means the same. Its functions must depend on nothing but the nodes.
 *
 * Summary rows are always included. Under `compare`, those above every other row
 * stay there, and the rest go below.
 */
export type ArrangementRule = {
  /** Left out, every row is included. */
  readonly isIncluded?: (node: RowNode) => boolean;
  /**
   * Left out, rows stand as in the table, and so do those it finds equal. It must
   * be consistent: when a comes before b and b before c, a comes before c. If it
   * is not, each row is still included once, but where is not certain.
   */
  readonly compare?: (a: RowNode, b: RowNode) => number;
};

// ============================================================================
// Constructors
// ============================================================================

/** The rows of `table` that `rule` includes, in its order. Goes through every row, and sorts them. */
export function arrange(table: NodeTable, rule: ArrangementRule): NodeArrangement {
  const storage = storageOf(table);
  return createArrangement(rule, storage, storage, slotOrderOf(storage, rule));
}

// ============================================================================
// Reads
// ============================================================================

/** Whether `value` is an arrangement of a node table. */
export function is(value: unknown): value is NodeArrangement {
  return value instanceof Arrangement;
}

/** The table whose rows it arranges, with those it leaves out. */
export function tableOf(arrangement: NodeArrangement): NodeTable {
  return arrangementOf(arrangement).storage as unknown as NodeTable;
}

// ============================================================================
// Updates
// ============================================================================

/** The rows of `table`, a later version, each placed by the values it has now. */
export function rearrange(arrangement: NodeArrangement, table: NodeTable): NodeArrangement {
  const { rule, storage: storageBefore, storageAsPlaced: storageAsPlacedBefore, included } = arrangementOf(arrangement);
  const storage = storageOf(table);
  if (storage === storageBefore && storage === storageAsPlacedBefore) return arrangement;
  return createArrangement(
    rule,
    storage,
    storage,
    slotOrderAfter(storageAsPlacedBefore, included.slotOrder, storage, rule),
  );
}

/**
 * The rows of `table`, a later version, where a row with other values holds its
 * place, included or not, until `rearrange`. So a row does not go from under the
 * hand that edits it. New rows are placed, and rows that went are gone.
 */
export function withTableHoldingPlace(arrangement: NodeArrangement, table: NodeTable): NodeArrangement {
  const { rule, storage: storageBefore, storageAsPlaced: storageAsPlacedBefore, included } = arrangementOf(arrangement);
  const storage = storageOf(table);
  if (storage === storageBefore) return arrangement;
  const storageAsPlaced = storage.withHeldNodes(storageBefore, storageAsPlacedBefore, (node) => {
    const slot = storageBefore.slotOf(node.rowKey);
    return slot !== undefined && hasSameRowReference(storageBefore.nodeIn(slot)!, node)
      ? storageAsPlacedBefore.nodeIn(slot)!
      : node;
  });
  return createArrangement(
    rule,
    storage,
    storageAsPlaced,
    slotOrderAfter(storageAsPlacedBefore, included.slotOrder, storageAsPlaced, rule),
  );
}

// ============================================================================
// Internal
// ============================================================================

const arrangementOf = (arrangement: NodeArrangement) => arrangement as unknown as Arrangement;

/** `slotOrder` is where the rule puts the rows of `storageAsPlaced`, which has the slots of `storage`. */
function createArrangement(
  rule: ArrangementRule,
  storage: NodeStorage,
  storageAsPlaced: NodeStorage,
  slotOrder: Uint32Array | null,
): NodeArrangement {
  return new Arrangement(
    rule,
    storage,
    storageAsPlaced,
    storage.withSlotOrder(slotOrder),
  ) as unknown as NodeArrangement;
}

/** Placing a row costs more than its share of a sort, but a sort of few rows costs little either way. */
const MIN_PLACEMENT_LIMIT = 16;

const isSummary = (node: RowNode) => node.kind === "summary";

function slotOrderOf(storage: NodeStorage, { isIncluded, compare }: ArrangementRule): Uint32Array | null {
  if (!isIncluded && !compare) return storage.slotOrder;
  const nodes: RowNode[] = [];
  storage.scan((batch) => void nodes.push(...batch), 0, storage.count);
  const included: number[] = [];
  for (let position = 0; position < nodes.length; position++) {
    if (!isIncluded || isSummary(nodes[position]) || isIncluded(nodes[position])) included.push(position);
  }
  let positions = included;
  if (compare) {
    const topCount = topSummaryCount(storage);
    const below: number[] = [];
    const sorted: number[] = [];
    for (const position of included)
      if (position >= topCount) (isSummary(nodes[position]) ? below : sorted).push(position);
    sorted.sort((a, b) => compare(nodes[a], nodes[b]) || a - b);
    positions = included.slice(0, topCount).concat(sorted, below);
  }
  return Uint32Array.from(positions, (position) => storage.slotAt(position));
}

/** How many summary rows stand above every other row. */
function topSummaryCount(storage: NodeStorage): number {
  let count = 0;
  while (count < storage.count && isSummary(storage.nodeAt(count)!)) count++;
  return count;
}

/**
 * What `slotOrderOf(after, rule)` would list, from what it listed for `before`.
 * The same object when the order is the same, though a row may have other values.
 */
function slotOrderAfter(
  before: NodeStorage,
  slotOrder: Uint32Array | null,
  after: NodeStorage,
  rule: ArrangementRule,
): Uint32Array | null {
  if (slotOrder === null || (!rule.isIncluded && !rule.compare)) return slotOrderOf(after, rule);
  const withChanged = slotOrderWithChanged(before, slotOrder, after, rule);
  if (withChanged !== null) return withChanged;
  const next = slotOrderOf(after, rule)!;
  return slotOrderEquals(slotOrder, next) ? slotOrder : next;
}

function slotOrderEquals(before: Uint32Array, after: Uint32Array): boolean {
  if (before.length !== after.length) return false;
  for (let position = 0; position < after.length; position++) if (before[position] !== after[position]) return false;
  return true;
}

/** Puts only the rows that changed in their places. Null when the rest may have moved too, or when a sort would cost less. */
function slotOrderWithChanged(
  before: NodeStorage,
  slotOrder: Uint32Array,
  after: NodeStorage,
  rule: ArrangementRule,
): Uint32Array | null {
  const changed = after.slotsChangedSince(before, MIN_PLACEMENT_LIMIT + (after.count >> 3));
  if (changed === null) return null;
  const changedSlots = new Set(changed);
  if (!areUnchangedInSameOrder(before, after, changedSlots)) return null;

  let compareSlots = (a: Slot, b: Slot) => after.positionOfSlot(a) - after.positionOfSlot(b);
  const { isIncluded, compare } = rule;
  if (compare) {
    const topCount = topSummaryCount(after);
    if (!hasSameUnchangedTopSummaries(before, after, topCount, changedSlots)) return null;
    const comparePositions = compareSlots;
    // Summary rows on top, then the rows that are sorted, then the other summary rows.
    const bandOf = (slot: Slot) =>
      !isSummary(after.nodeIn(slot)!) ? 1 : after.positionOfSlot(slot) < topCount ? 0 : 2;
    compareSlots = (a, b) => {
      const [bandA, bandB] = [bandOf(a), bandOf(b)];
      if (bandA !== bandB) return bandA - bandB;
      return (bandA === 1 && compare(after.nodeIn(a)!, after.nodeIn(b)!)) || comparePositions(a, b);
    };
  }

  const includedBefore = after.withSlotOrder(slotOrder);
  const leavingPositions = changed
    .map((slot) => includedBefore.positionOfSlot(slot))
    .filter((position) => position >= 0)
    .sort((a, b) => a - b);
  const arriving = changed.filter((slot) => {
    const node = after.nodeIn(slot);
    return node && (!isIncluded || isSummary(node) || isIncluded(node));
  });
  // Most changes of values move nothing, and are then told by the rows beside them.
  const arrivingSlots = new Set(arriving);
  const isIncludedNow = (slot: Slot) => !changedSlots.has(slot) || arrivingSlots.has(slot);
  if (
    leavingPositions.length === arriving.length &&
    leavingPositions.every((position) => isInPlace(slotOrder, position, isIncludedNow, compareSlots))
  ) {
    return slotOrder;
  }

  const staying = new Uint32Array(slotOrder.length - leavingPositions.length);
  let copiedTo = 0;
  leavingPositions.forEach((position, index) => {
    staying.set(slotOrder.subarray(copiedTo, position), copiedTo - index);
    copiedTo = position + 1;
  });
  staying.set(slotOrder.subarray(copiedTo), copiedTo - leavingPositions.length);

  arriving.sort(compareSlots);
  const next = new Uint32Array(staying.length + arriving.length);
  let placedTo = 0;
  arriving.forEach((slot, index) => {
    const insertAt = firstAfter(staying, slot, placedTo, compareSlots);
    next.set(staying.subarray(placedTo, insertAt), placedTo + index);
    next[insertAt + index] = slot;
    placedTo = insertAt;
  });
  next.set(staying.subarray(placedTo), placedTo + arriving.length);
  return next;
}

/** Whether the rows that did not change stand in the same order in both tables. They do not when both were made from a third. */
function areUnchangedInSameOrder(before: NodeStorage, after: NodeStorage, changedSlots: ReadonlySet<Slot>): boolean {
  if (before.slotOrder === after.slotOrder) return true;
  let [positionBefore, position] = [0, 0];
  while (positionBefore < before.count || position < after.count) {
    const slotBefore = positionBefore < before.count ? before.slotAt(positionBefore) : null;
    const slot = position < after.count ? after.slotAt(position) : null;
    if (slotBefore === slot) {
      positionBefore++;
      position++;
    } else if (slotBefore !== null && changedSlots.has(slotBefore)) positionBefore++;
    else if (slot !== null && changedSlots.has(slot)) position++;
    else return false;
  }
  return true;
}

/** Whether the summary rows that did not change are on top in both tables, or in neither. */
function hasSameUnchangedTopSummaries(
  before: NodeStorage,
  after: NodeStorage,
  topCount: number,
  changedSlots: ReadonlySet<Slot>,
): boolean {
  const topCountBefore = topSummaryCount(before);
  const unchangedCountIn = (storage: NodeStorage, count: number) => {
    let unchangedCount = 0;
    for (let position = 0; position < count; position++)
      if (!changedSlots.has(storage.slotAt(position))) unchangedCount++;
    return unchangedCount;
  };
  return unchangedCountIn(before, topCountBefore) === unchangedCountIn(after, topCount);
}

/** Whether the row at `position` is still included, and between the rows beside it. */
function isInPlace(
  slotOrder: Uint32Array,
  position: number,
  isIncludedNow: (slot: Slot) => boolean,
  compareSlots: (a: Slot, b: Slot) => number,
): boolean {
  const slot = slotOrder[position];
  if (!isIncludedNow(slot)) return false;
  return [position - 1, position + 1].every((neighbor) => {
    if (neighbor < 0 || neighbor >= slotOrder.length) return true;
    return isIncludedNow(slotOrder[neighbor]) && compareSlots(slotOrder[neighbor], slot) * (neighbor - position) > 0;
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
