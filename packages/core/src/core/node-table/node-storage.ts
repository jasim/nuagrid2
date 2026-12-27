// Immutable, copy-on-write storage backing `NodeTable` and `NodeArrangement`.
//
// Because tables are immutable values—every edit produces a new table without
// mutating the old one—storing rows in a single flat array would require copying
// the entire array on every edit and scanning every row to diff two versions.
//
// Instead, storage splits identity, storage, and row order:
// - `Slot`: a fixed numeric ID assigned to a row for its lifetime (removed
//   slots become `null`).
// - `chunks`: 1,024-element arrays indexed by `Slot`. Chunks hold only
//   references to `RowNode` objects (the actual row data lives on `RowNode`).
//   Editing a row copies only the touched chunk and shares the rest, so diffs
//   skip unchanged chunks with a single `===` check.
// - `slotOrder`: a `Uint32Array` of slots in row order (`null` when
//   position equals slot). Sorting, filtering, inserting, or removing builds a
//   new `slotOrder` without moving anything in `chunks`.
//
// `slotOrder` is one flat array on purpose, though an insert or a remove copies
// it: `docs/performance.md` has the ruling and its reason. Do not split it into
// pieces to make one save faster.
//
// Derived indexes (`SlotIndex` for `rowKey -> slot`, `positionsBySlotOrder` for
// `slot -> position`) are computed lazily and shared across versions. Because a
// shared `SlotIndex` accumulates slots from sibling/newer versions, every lookup
// verifies that the slot still holds that `rowKey` in the querying table so
// versions remain strictly isolated in behavior (sharing affects cost only).

import type { RowKey, RowNode } from "../shared";
import type { ArrangementRule, NodeArrangement } from "./node-arrangement";
import type { NodeTable } from "./node-table";

/** A change to the rows at positions of one table. A position is never both replaced and removed. */
export type StorageUpdate = {
  readonly replaced: ReadonlyMap<number, RowNode>;
  readonly removed: ReadonlySet<number>;
  /** What to put before each position. The number of rows is the end. */
  readonly insertedBefore: ReadonlyMap<number, readonly RowNode[]>;
};

export type Slot = number;
/** Null where a row was removed. */
type Chunk = readonly (RowNode | null)[];

const CHUNK_BITS = 10;
const CHUNK_SIZE = 1 << CHUNK_BITS;
const CHUNK_MASK = CHUNK_SIZE - 1;

/**
 * The slots each key has had, for every table made from one list. It is only
 * ever added to, so a slot found here must be checked against the table that
 * asks: another may have put another row there. What other tables added may
 * make an update of this one start over, which costs more and answers the same.
 */
class SlotIndex {
  private slotsByKey: Map<RowKey, Slot | Slot[]> | null;
  private addedCount = 0;

  constructor(
    slotByKey: Map<RowKey, Slot> | null,
    private readonly startingCount: number,
  ) {
    this.slotsByKey = slotByKey;
  }

  /**
   * Whether a table of `nodeCount` rows may share it once `addedCount` more slots
   * are in it. Most of them must be of rows that table has, and no more may be
   * added than it started with, or the table it was made for would keep them all
   * when the tables that added them are gone. The chunk more is for small tables.
   */
  canServe(nodeCount: number, addedCount: number): boolean {
    const slotCount = this.startingCount + this.addedCount + addedCount;
    return slotCount <= 2 * Math.min(this.startingCount, nodeCount) + CHUNK_SIZE;
  }

  /** `forEachSlot` gives the rows to start from. An update asks before it adds or removes any, so they are every row there has been. */
  slotsWith(
    rowKey: RowKey,
    forEachSlot: (visit: (node: RowNode, slot: Slot) => void) => void,
  ): Slot | Slot[] | undefined {
    if (this.slotsByKey === null) {
      const slotsByKey = new Map<RowKey, Slot | Slot[]>();
      forEachSlot((node, slot) => void slotsByKey.set(node.rowKey, slot));
      this.slotsByKey = slotsByKey;
    }
    return this.slotsByKey.get(rowKey);
  }

  add(rowKey: RowKey, slot: Slot): void {
    const before = this.slotsByKey!.get(rowKey);
    const slots = before === undefined ? [] : typeof before === "number" ? [before] : before;
    // Two tables made from one put their own rows in the same slot.
    if (slots.includes(slot)) return;
    this.addedCount++;
    this.slotsByKey!.set(rowKey, slots.length === 0 ? slot : [...slots, slot]);
  }
}

/** Where each slot stands in an order, or -1. */
const positionsBySlotOrder = new WeakMap<Uint32Array, Int32Array>();

export class NodeStorage {
  private constructor(
    private readonly chunks: readonly Chunk[],
    /** How many slots there are, with those whose rows were removed. */
    readonly slotCount: number,
    /** Null when each row stands at its slot's number, as when a list has just come. */
    readonly slotOrder: Uint32Array | null,
    private readonly index: SlotIndex,
  ) {}

  static create(nodes: readonly RowNode[], positionByKey: Map<RowKey, number> | null): NodeStorage {
    const chunks: Chunk[] = [];
    for (let start = 0; start < nodes.length; start += CHUNK_SIZE) chunks.push(nodes.slice(start, start + CHUNK_SIZE));
    return new NodeStorage(chunks, nodes.length, null, new SlotIndex(positionByKey, nodes.length));
  }

  get count(): number {
    return this.slotOrder === null ? this.slotCount : this.slotOrder.length;
  }

  nodeAt(position: number): RowNode | undefined {
    if (position < 0 || position >= this.count) return undefined;
    return this.nodeIn(this.slotOrder === null ? position : this.slotOrder[position])!;
  }

  slotAt(position: number): Slot {
    return this.slotOrder === null ? position : this.slotOrder[position];
  }

  nodeIn(slot: Slot): RowNode | null | undefined {
    return this.chunks[slot >> CHUNK_BITS]?.[slot & CHUNK_MASK];
  }

  positionOf(rowKey: RowKey): number {
    const slot = this.slotOf(rowKey);
    return slot === undefined ? -1 : this.positionOfSlot(slot);
  }

  /** The slot of the row with `rowKey`, though an arrangement may leave it out. */
  slotOf(rowKey: RowKey): Slot | undefined {
    const found = this.index.slotsWith(rowKey, (visit) => this.forEachSlot(visit));
    return (typeof found === "number" ? [found] : found)?.find((slot) => this.nodeIn(slot)?.rowKey === rowKey);
  }

  /** Where the row in a slot stands, or -1 when an arrangement leaves it out, or only a later table has the slot. */
  positionOfSlot(slot: Slot): number {
    if (this.slotOrder === null) return slot < this.slotCount ? slot : -1;
    return positionsOf(this.slotOrder)[slot] ?? -1;
  }

  private forEachSlot(visit: (node: RowNode, slot: Slot) => void): void {
    for (let slot = 0; slot < this.slotCount; slot++) {
      const node = this.nodeIn(slot);
      if (node) visit(node, slot);
    }
  }

  scan(visit: (nodes: readonly RowNode[], firstPosition: number) => void, from: number, to: number): void {
    if (this.slotOrder === null) {
      for (let position = from; position < to;) {
        const chunk = this.chunks[position >> CHUNK_BITS] as readonly RowNode[];
        const start = position & CHUNK_MASK;
        const end = Math.min(chunk.length, start + to - position);
        visit(start === 0 && end === chunk.length ? chunk : chunk.slice(start, end), position);
        position += end - start;
      }
      return;
    }
    const batch: RowNode[] = [];
    for (let position = from; position < to; position += batch.length) {
      batch.length = Math.min(CHUNK_SIZE, to - position);
      for (let index = 0; index < batch.length; index++) batch[index] = this.nodeAt(position + index)!;
      visit(batch, position);
    }
  }

  /** Each has the key of the row it takes the place of. */
  withNodesAt(replaced: ReadonlyMap<number, RowNode>): NodeStorage {
    const chunks = this.chunksWith(replaced);
    return new NodeStorage(chunks, this.slotCount, this.slotOrder, this.index);
  }

  private chunksWith(replaced: ReadonlyMap<number, RowNode | null>): (RowNode | null)[][] {
    const chunks = this.chunks.slice() as (RowNode | null)[][];
    const copied = new Set<number>();
    for (const [position, node] of replaced) {
      const slot = this.slotOrder === null ? position : this.slotOrder[position];
      const chunkIndex = slot >> CHUNK_BITS;
      if (!copied.has(chunkIndex)) {
        copied.add(chunkIndex);
        chunks[chunkIndex] = chunks[chunkIndex].slice();
      }
      chunks[chunkIndex][slot & CHUNK_MASK] = node;
    }
    return chunks;
  }

  withUpdate({ replaced, removed, insertedBefore }: StorageUpdate): NodeStorage {
    let insertedCount = 0;
    for (const nodes of insertedBefore.values()) insertedCount += nodes.length;
    const count = this.count - removed.size + insertedCount;
    // Slots of removed rows are never used again, and the index keeps those and the ones that other tables added.
    // Once it has too many, start over. A table with no rows has nothing to share, and the one empty table must
    // not gather everyone's keys.
    if (this.count === 0 || !this.index.canServe(count, insertedCount))
      return this.rebuilt({ replaced, removed, insertedBefore });

    const changed = new Map<number, RowNode | null>(replaced);
    for (const position of removed) changed.set(position, null);
    const chunks = this.chunksWith(changed);
    for (const nodes of insertedBefore.values()) for (const { rowKey } of nodes) this.clearSlotOf(rowKey, chunks);

    // A table made earlier may have put a row of its own in the next slot, in a chunk of its own.
    let slotCount = this.slotCount;
    const tailChunkIndex = slotCount >> CHUNK_BITS;
    if (insertedCount > 0 && tailChunkIndex < chunks.length) chunks[tailChunkIndex] = chunks[tailChunkIndex].slice();
    const slotOrder = new Uint32Array(count);
    let filledCount = 0;
    let copiedTo = 0;
    const copyTo = (position: number) => {
      const { slotOrder: before } = this;
      if (before === null) for (let slot = copiedTo; slot < position; slot++) slotOrder[filledCount++] = slot;
      else {
        slotOrder.set(before.subarray(copiedTo, position), filledCount);
        filledCount += position - copiedTo;
      }
      copiedTo = position;
    };
    for (const position of [...new Set([...removed, ...insertedBefore.keys()])].sort((a, b) => a - b)) {
      copyTo(position);
      for (const node of insertedBefore.get(position) ?? []) {
        const slot = slotCount++;
        const chunkIndex = slot >> CHUNK_BITS;
        (chunks[chunkIndex] ??= [])[slot & CHUNK_MASK] = node;
        this.index.add(node.rowKey, slot);
        slotOrder[filledCount++] = slot;
      }
      if (removed.has(position)) copiedTo = position + 1;
    }
    copyTo(this.count);
    return new NodeStorage(chunks, slotCount, slotOrder, this.index);
  }

  /** Empties in `chunks` the slot that `rowKey` has here, for a row that is given another: one that an arrangement left out is in its slot still, and a key in two slots would be found in the wrong one. */
  private clearSlotOf(rowKey: RowKey, chunks: (RowNode | null)[][]): void {
    const slot = this.slotOf(rowKey);
    if (slot === undefined) return;
    const chunkIndex = slot >> CHUNK_BITS;
    if (chunks[chunkIndex][slot & CHUNK_MASK] === null) return;
    chunks[chunkIndex] = chunks[chunkIndex].slice();
    chunks[chunkIndex][slot & CHUNK_MASK] = null;
  }

  private rebuilt({ replaced, removed, insertedBefore }: StorageUpdate): NodeStorage {
    const nodes: RowNode[] = [];
    for (let position = 0; position <= this.count; position++) {
      for (const node of insertedBefore.get(position) ?? []) nodes.push(node);
      if (position < this.count && !removed.has(position)) nodes.push(replaced.get(position) ?? this.nodeAt(position)!);
    }
    return NodeStorage.create(nodes, null);
  }

  /** The same rows in the order of `slotOrder`, which lists slots that hold a row, each at most once. */
  withSlotOrder(slotOrder: Uint32Array | null): NodeStorage {
    return slotOrder === this.slotOrder ? this : new NodeStorage(this.chunks, this.slotCount, slotOrder, this.index);
  }

  /** The slots that hold another row than in `before`, or that only one of the two has. Null when there are more than `limit`. */
  slotsChangedSince(before: NodeStorage, limit = Infinity): Slot[] | null {
    const changed: Slot[] = [];
    for (let chunkIndex = 0; chunkIndex < Math.max(this.chunks.length, before.chunks.length); chunkIndex++) {
      const chunkBefore = before.chunks[chunkIndex] ?? [];
      const chunk = this.chunks[chunkIndex] ?? [];
      if (chunkBefore === chunk) continue;
      for (let index = 0; index < Math.max(chunkBefore.length, chunk.length); index++) {
        if ((chunkBefore[index] ?? null) !== (chunk[index] ?? null)) changed.push((chunkIndex << CHUNK_BITS) + index);
      }
      if (changed.length > limit) return null;
    }
    return changed;
  }

  /**
   * This table with the node that `getHeldNode` gives for each row in place of its
   * own. `held` is `before` with the nodes that rows of it hold, so a chunk that this
   * table shares with `before` is taken from there whole.
   */
  withHeldNodes(before: NodeStorage, held: NodeStorage, getHeldNode: (node: RowNode) => RowNode): NodeStorage {
    let hasHeldNodes = false;
    const chunks = this.chunks.map((chunk, chunkIndex) => {
      if (chunk === before.chunks[chunkIndex]) {
        hasHeldNodes ||= held.chunks[chunkIndex] !== chunk;
        return held.chunks[chunkIndex];
      }
      let next: (RowNode | null)[] | null = null;
      for (let index = 0; index < chunk.length; index++) {
        const node = chunk[index];
        if (node === null) continue;
        const heldInstead = getHeldNode(node);
        if (heldInstead !== node) (next ??= chunk.slice())[index] = heldInstead;
      }
      hasHeldNodes ||= next !== null;
      return next ?? chunk;
    });
    return hasHeldNodes ? new NodeStorage(chunks, this.slotCount, this.slotOrder, this.index) : this;
  }

  /** The first position where another slot stands than in `before`, which has as many rows, or -1. Reads no row, so it is quick. */
  firstMovedPositionSince(before: NodeStorage): number {
    if (this.slotOrder === before.slotOrder) return -1;
    for (let position = 0; position < this.count; position++)
      if (this.slotAt(position) !== before.slotAt(position)) return position;
    return -1;
  }

  /**
   * Whether `predicate` holds for each row that is another object than in `before`,
   * which has as many. It is asked until it fails. `isSameSlotOrder` is whether
   * `firstMovedPositionSince(before)` found nothing.
   *
   * With one slot order, comparing only the chunks that differ misses no row: each
   * position has the same slot in both, so where the row differs, the chunk that
   * holds the slot differs too, and the row stands at that one position in both.
   * This rests on equal contents, not on `slotOrder` being the same array. After a
   * save the grid's table and the data source's have equal orders in two arrays, as
   * an insert or a remove makes a new one, and to ask for the same array would
   * compare every row: half the time of a save at a million rows.
   *
   * The same `SlotIndex` is asked for only for speed. Tables with two were made
   * from two lists and share no chunk, so every slot would be collected before
   * `predicate` could stop at the first.
   */
  everyDifference(
    before: NodeStorage,
    isSameSlotOrder: boolean,
    predicate: (position: number, nodeBefore: RowNode, nodeAfter: RowNode) => boolean,
  ): boolean {
    if (this.index !== before.index || !isSameSlotOrder) {
      for (let position = 0; position < this.count; position++) {
        const nodeBefore = before.nodeAt(position)!;
        const nodeAfter = this.nodeAt(position)!;
        if (nodeBefore !== nodeAfter && !predicate(position, nodeBefore, nodeAfter)) return false;
      }
      return true;
    }
    for (const slot of this.slotsChangedSince(before)!) {
      // A row that an arrangement leaves out stands nowhere.
      const position = this.positionOfSlot(slot);
      if (position >= 0 && !predicate(position, before.nodeIn(slot)!, this.nodeIn(slot)!)) return false;
    }
    return true;
  }
}

/** Where each slot stands in `slotOrder`. It is kept by the order, so it may depend on nothing else, such as how many slots a table has. */
function positionsOf(slotOrder: Uint32Array): Int32Array {
  let positions = positionsBySlotOrder.get(slotOrder);
  if (positions === undefined) {
    let lastSlot = -1;
    for (let position = 0; position < slotOrder.length; position++)
      if (slotOrder[position] > lastSlot) lastSlot = slotOrder[position];
    positions = new Int32Array(lastSlot + 1).fill(-1);
    for (let position = 0; position < slotOrder.length; position++) positions[slotOrder[position]] = position;
    positionsBySlotOrder.set(slotOrder, positions);
  }
  return positions;
}

export class Arrangement {
  constructor(
    readonly rule: ArrangementRule,
    readonly storage: NodeStorage,
    /** `storage`, with each row that holds its place as it was when it was placed. The order is that of these. */
    readonly storageAsPlaced: NodeStorage,
    readonly included: NodeStorage,
  ) {}
}

/** How the rows of `nodes` are kept. An arrangement is read as the rows it includes. */
export function storageOf(nodes: NodeTable | NodeArrangement): NodeStorage {
  const kept: unknown = nodes;
  return kept instanceof Arrangement ? kept.included : (kept as NodeStorage);
}

/** `storage` as the callers of this directory hold it. */
export function asNodeTable(storage: NodeStorage): NodeTable {
  return storage as unknown as NodeTable;
}
