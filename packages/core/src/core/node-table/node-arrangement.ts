// Filtered and/or sorted view over a `NodeTable`.
//
// A `NodeArrangement` keeps a reference to its underlying `NodeTable`
// (including excluded rows) and exposes its included rows through the same
// `NodeTable` read functions (`count`, `at`, `positionOf`, `byKey`, `scan`,
// `change`).
//
// When a newer `NodeTable` version arrives from the same lineage, `rearrange`
// and `replaceTableHoldingRowsInPlace` update the arrangement incrementally by checking
// only changed slots instead of re-sorting the whole table:
// - `rearrange(arrangement, nextTable)` produces the same rows and order as
//   `arrange(nextTable, rule)`.
// - `replaceTableHoldingRowsInPlace(arrangement, nextTable)` keeps edited rows at their
//   previous position and inclusion until `rearrange` is called.
//
// Example lifecycle:
//
//   let view = NodeArrangement.arrange(table, { isIncluded, compare });
//   view = NodeArrangement.replaceTableHoldingRowsInPlace(view, tableAfterEdit);
//   view = NodeArrangement.rearrange(view, tableAfterEdit);

import type { RowNode } from "../shared";
import { Arrangement, storageOf, type NodeStorage, type Slot } from "./node-storage";
import type { NodeTable } from "./node-table";
import { hasSameRowReference } from "./same-row-reference";

// ============================================================================
// Types
// ============================================================================

declare const nodeArrangementBrand: unique symbol;

/** Opaque filtered and/or sorted view of a `NodeTable`. Read its rows through `NodeTable` functions (`count`, `at`, `byKey`, `scan`, etc.). */
export type NodeArrangement = { readonly [nodeArrangementBrand]: true };

/**
 * Filter and sort rule for `arrange`. Both callbacks must be pure functions of
 * their `RowNode` arguments.
 *
 * Rows with `kind: "summary"` are always included regardless of `isIncluded`.
 * When `compare` is provided, leading summary rows stay pinned at the top,
 * remaining non-summary rows are sorted stably, and all other summary rows are
 * placed at the bottom in their table order.
 */
export type ArrangementRule = {
  /** Returns `true` to include `node`. When omitted, all rows are included. */
  readonly isIncluded?: (node: RowNode) => boolean;
  /**
   * Comparator ordering two non-summary rows. When omitted, rows keep their
   * table order (and equal rows also keep their table order). Must be
   * transitive for deterministic placement across incremental updates.
   */
  readonly compare?: (a: RowNode, b: RowNode) => number;
};

// ============================================================================
// Constructors
// ============================================================================

/** Builds a `NodeArrangement` over `table` by filtering and sorting every row according to `rule`. */
export function arrange(table: NodeTable, rule: ArrangementRule): NodeArrangement {
  const storage = storageOf(table);
  return createArrangement(rule, storage, storage, slotOrderOf(storage, rule));
}

// ============================================================================
// Reads
// ============================================================================

/** Returns `true` when `value` is a `NodeArrangement`. */
export function is(value: unknown): value is NodeArrangement {
  return value instanceof Arrangement;
}

/** Returns the underlying `NodeTable` arranged by `arrangement`, including rows excluded by `isIncluded`. */
export function tableOf(arrangement: NodeArrangement): NodeTable {
  return arrangementOf(arrangement).storage as unknown as NodeTable;
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Updates `arrangement` to reflect `table`, re-evaluating inclusion and sort
 * order for every row from its current values. Produces the same result as
 * `arrange(table, rule)`, but skips a full sort when few slots changed and
 * unchanged rows kept their relative order.
 */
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
 * Updates `arrangement` to reflect `table` while holding rows whose
 * `RowReference` (`rowKey`, `kind`, `variant`, `depth`) did not change at
 * their previous position and inclusion until `rearrange` is called. This
 * prevents a row from jumping away or disappearing immediately after an edit.
 * Inserted rows are placed by `rule` and removed rows are dropped.
 */
export function replaceTableHoldingRowsInPlace(arrangement: NodeArrangement, table: NodeTable): NodeArrangement {
  const { rule, storage: storageBefore, storageAsPlaced: storageAsPlacedBefore, included } = arrangementOf(arrangement);
  const storage = storageOf(table);
  if (storage === storageBefore) return arrangement;
  const storageAsPlaced = storage.holdNodes(storageBefore, storageAsPlacedBefore, (node) => {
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
  return new Arrangement(rule, storage, storageAsPlaced, storage.setSlotOrder(slotOrder)) as unknown as NodeArrangement;
}

/** Minimum changed-row threshold before falling back to a full sort (small tables are cheap to sort either way). */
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

/** Computes the updated `slotOrder` for `after`, reusing `slotOrder` by reference when the sequence of slots is unchanged. */
function slotOrderAfter(
  before: NodeStorage,
  slotOrder: Uint32Array | null,
  after: NodeStorage,
  rule: ArrangementRule,
): Uint32Array | null {
  if (slotOrder === null || (!rule.isIncluded && !rule.compare)) return slotOrderOf(after, rule);
  const updatedSlotOrder = placeChangedSlots(before, slotOrder, after, rule);
  if (updatedSlotOrder !== null) return updatedSlotOrder;
  const next = slotOrderOf(after, rule)!;
  return slotOrderEquals(slotOrder, next) ? slotOrder : next;
}

function slotOrderEquals(before: Uint32Array, after: Uint32Array): boolean {
  if (before.length !== after.length) return false;
  for (let position = 0; position < after.length; position++) if (before[position] !== after[position]) return false;
  return true;
}

/** Incrementally re-places only changed slots into `slotOrder`, or returns `null` when unchanged rows moved or a full sort is cheaper. */
function placeChangedSlots(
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
    // Order slots into three bands: leading summaries (0), sorted body rows (1), and trailing summaries (2).
    const bandOf = (slot: Slot) =>
      !isSummary(after.nodeIn(slot)!) ? 1 : after.positionOfSlot(slot) < topCount ? 0 : 2;
    compareSlots = (a, b) => {
      const [bandA, bandB] = [bandOf(a), bandOf(b)];
      if (bandA !== bandB) return bandA - bandB;
      return (bandA === 1 && compare(after.nodeIn(a)!, after.nodeIn(b)!)) || comparePositions(a, b);
    };
  }

  const includedBefore = after.setSlotOrder(slotOrder);
  const leavingPositions = changed
    .map((slot) => includedBefore.positionOfSlot(slot))
    .filter((position) => position >= 0)
    .sort((a, b) => a - b);
  const arriving = changed.filter((slot) => {
    const node = after.nodeIn(slot);
    return node && (!isIncluded || isSummary(node) || isIncluded(node));
  });
  // Fast path: when every changed row stays included and still sits in sorted order between its neighbors, reuse `slotOrder`.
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

/** Verifies that slots absent from `changedSlots` appear in the same relative order in `before` and `after` (which can be false across sibling branches). */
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

/** Verifies that no unchanged summary row moved between the leading summary band and the trailing summary band. */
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

/** Returns `true` when the row at `position` stays included and sorts cleanly between its immediate neighbors. */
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

/** Binary-searches `slots[from..]` for the first index whose slot sorts strictly after `slot`. */
function firstAfter(slots: Uint32Array, slot: Slot, from: number, compareSlots: (a: Slot, b: Slot) => number): number {
  let [low, high] = [from, slots.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (compareSlots(slots[middle], slot) > 0) high = middle;
    else low = middle + 1;
  }
  return low;
}
