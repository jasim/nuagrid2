// How a table keeps its rows.
//
// Each row has a slot, a number that stays its own for as long as the row is
// there. The slots are cut into chunks of 1024, so a new row in a slot copies
// one chunk and shares the rest. Where rows stand is apart from that: `slotOrder`
// lists their slots. So a sort, a filter or a row that moves changes numbers
// and moves no rows, and rows that were not touched are found to be the same a
// chunk at a time.
//
// What can be worked out from a table, such as where a key is, is kept with
// what it was worked out from and shared by every table it still holds for.
// Tables that share it can be told apart only by what they cost: what is done
// with one, even one thrown away, never changes what another answers. So
// whatever is found in what they share is checked against the table that asks.

import type { RowKey, TreeNode } from "../shared";

/** A change to the rows at positions of one table. A position is never both replaced and removed. */
export type StorageUpdate = {
  readonly replaced: ReadonlyMap<number, TreeNode>;
  readonly removed: ReadonlySet<number>;
  /** What to put before each position. The number of rows is the end. */
  readonly insertedBefore: ReadonlyMap<number, readonly TreeNode[]>;
};

type Slot = number;
/** Null where a row was removed. */
type Chunk = readonly (TreeNode | null)[];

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

  /** `eachSlot` gives the rows to start from. An update asks before it adds or removes any, so they are every row there has been. */
  slotsWith(rowKey: RowKey, eachSlot: (visit: (node: TreeNode, slot: Slot) => void) => void): Slot | Slot[] | undefined {
    if (this.slotsByKey === null) {
      const slotsByKey = new Map<RowKey, Slot | Slot[]>();
      eachSlot((node, slot) => void slotsByKey.set(node.rowKey, slot));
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

/** Where each slot stands in an order, or -1. An order that is here lists no slot twice. */
const positionsBySlotOrder = new WeakMap<Uint32Array, Int32Array>();
/** How many rows a table must have for an order of positions to list only rows that are there. */
const leastCountByOrder = new WeakMap<Uint32Array, number>();
/** The slots an order of positions came to, over the order of slots that the positions were in. */
const slotsByOrder = new WeakMap<Uint32Array, { readonly over: Uint32Array; readonly slots: Uint32Array }>();

export class NodeStorage {
  private constructor(
    private readonly chunks: readonly Chunk[],
    /** How many slots there are, with those whose rows were removed. */
    private readonly slotCount: number,
    /** Null when each row stands at its slot's number, as when a list has just come. */
    private readonly slotOrder: Uint32Array | null,
    private readonly index: SlotIndex,
  ) {}

  static of(nodes: readonly TreeNode[], positionByKey: Map<RowKey, number> | null): NodeStorage {
    const chunks: Chunk[] = [];
    for (let start = 0; start < nodes.length; start += CHUNK_SIZE) chunks.push(nodes.slice(start, start + CHUNK_SIZE));
    return new NodeStorage(chunks, nodes.length, null, new SlotIndex(positionByKey, nodes.length));
  }

  get count(): number {
    return this.slotOrder === null ? this.slotCount : this.slotOrder.length;
  }

  nodeAt(position: number): TreeNode | undefined {
    if (position < 0 || position >= this.count) return undefined;
    return this.nodeIn(this.slotOrder === null ? position : this.slotOrder[position])!;
  }

  private nodeIn(slot: Slot): TreeNode | null | undefined {
    return this.chunks[slot >> CHUNK_BITS]?.[slot & CHUNK_MASK];
  }

  positionOf(rowKey: RowKey): number {
    const found = this.index.slotsWith(rowKey, (visit) => this.eachSlot(visit));
    if (found === undefined) return -1;
    for (const slot of typeof found === "number" ? [found] : found) {
      if (this.nodeIn(slot)?.rowKey !== rowKey) continue;
      // A row that a filter leaves out keeps its slot, and stands nowhere. Another with its key may stand elsewhere.
      const position = this.positionOfSlot(slot);
      if (position >= 0) return position;
    }
    return -1;
  }

  private positionOfSlot(slot: Slot): number {
    if (this.slotOrder === null) return slot;
    return positionsOf(this.slotOrder, this.slotCount)[slot] ?? -1;
  }

  private eachSlot(visit: (node: TreeNode, slot: Slot) => void): void {
    for (let slot = 0; slot < this.slotCount; slot++) {
      const node = this.nodeIn(slot);
      if (node) visit(node, slot);
    }
  }

  scan(visit: (nodes: readonly TreeNode[], firstPosition: number) => void, from: number, to: number): void {
    if (this.slotOrder === null) {
      for (let position = from; position < to; ) {
        const chunk = this.chunks[position >> CHUNK_BITS] as readonly TreeNode[];
        const start = position & CHUNK_MASK;
        const end = Math.min(chunk.length, start + to - position);
        visit(start === 0 && end === chunk.length ? chunk : chunk.slice(start, end), position);
        position += end - start;
      }
      return;
    }
    const some: TreeNode[] = [];
    for (let position = from; position < to; position += some.length) {
      some.length = Math.min(CHUNK_SIZE, to - position);
      for (let index = 0; index < some.length; index++) some[index] = this.nodeAt(position + index)!;
      visit(some, position);
    }
  }

  /** Each has the key of the row it takes the place of. */
  withNodesAt(replaced: ReadonlyMap<number, TreeNode>): NodeStorage {
    const chunks = this.chunksWith(replaced);
    return new NodeStorage(chunks, this.slotCount, this.slotOrder, this.index);
  }

  private chunksWith(replaced: ReadonlyMap<number, TreeNode | null>): (TreeNode | null)[][] {
    const chunks = this.chunks.slice() as (TreeNode | null)[][];
    const copied = new Set<number>();
    for (const [position, node] of replaced) {
      const slot = this.slotOrder === null ? position : this.slotOrder[position];
      const at = slot >> CHUNK_BITS;
      if (!copied.has(at)) {
        copied.add(at);
        chunks[at] = chunks[at].slice();
      }
      chunks[at][slot & CHUNK_MASK] = node;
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
    if (this.count === 0 || !this.index.canServe(count, insertedCount)) return this.rebuilt({ replaced, removed, insertedBefore });

    const changed = new Map<number, TreeNode | null>(replaced);
    for (const position of removed) changed.set(position, null);
    const chunks = this.chunksWith(changed);

    // A table made earlier may have put a row of its own in the next slot, in a chunk of its own.
    let slotCount = this.slotCount;
    const tail = slotCount >> CHUNK_BITS;
    if (insertedCount > 0 && tail < chunks.length) chunks[tail] = chunks[tail].slice();
    const slotOrder = new Uint32Array(count);
    let filled = 0;
    let copiedTo = 0;
    const copyTo = (position: number) => {
      const { slotOrder: before } = this;
      if (before === null) for (let slot = copiedTo; slot < position; slot++) slotOrder[filled++] = slot;
      else {
        slotOrder.set(before.subarray(copiedTo, position), filled);
        filled += position - copiedTo;
      }
      copiedTo = position;
    };
    for (const position of [...new Set([...removed, ...insertedBefore.keys()])].sort((a, b) => a - b)) {
      copyTo(position);
      for (const node of insertedBefore.get(position) ?? []) {
        const slot = slotCount++;
        const at = slot >> CHUNK_BITS;
        (chunks[at] ??= [])[slot & CHUNK_MASK] = node;
        this.index.add(node.rowKey, slot);
        slotOrder[filled++] = slot;
      }
      if (removed.has(position)) copiedTo = position + 1;
    }
    copyTo(this.count);
    return new NodeStorage(chunks, slotCount, slotOrder, this.index);
  }

  private rebuilt({ replaced, removed, insertedBefore }: StorageUpdate): NodeStorage {
    const nodes: TreeNode[] = [];
    for (let position = 0; position <= this.count; position++) {
      for (const node of insertedBefore.get(position) ?? []) nodes.push(node);
      if (position < this.count && !removed.has(position)) nodes.push(replaced.get(position) ?? this.nodeAt(position)!);
    }
    return NodeStorage.of(nodes, null);
  }

  arranged(order: Uint32Array): NodeStorage {
    // Asked of every table, because an order that one can take may list rows that another does not have.
    if (leastCountFor(order) > this.count) throw new Error(`The order lists a row that is not there: the table has ${this.count}`);
    const { slotOrder: over } = this;
    let slots = order;
    if (over !== null) {
      const known = slotsByOrder.get(order);
      slots = known?.over === over ? known.slots : order.map((position) => over[position]);
      slotsByOrder.set(order, { over, slots });
    }
    positionsOf(slots, this.slotCount);
    return new NodeStorage(this.chunks, this.slotCount, slots, this.index);
  }

  /** Calls `visit` for each row that is another object than in `before`, which has as many, until it returns false. Returns whether it never did. */
  eachDifference(before: NodeStorage, visit: (position: number, was: TreeNode, is: TreeNode) => boolean): boolean {
    if (this.index !== before.index || this.slotOrder !== before.slotOrder) {
      for (let position = 0; position < this.count; position++) {
        const was = before.nodeAt(position)!;
        const is = this.nodeAt(position)!;
        if (was !== is && !visit(position, was, is)) return false;
      }
      return true;
    }
    for (let at = 0; at < this.chunks.length; at++) {
      const was = before.chunks[at];
      const is = this.chunks[at];
      if (was === is) continue;
      for (let index = 0; index < is.length; index++) {
        if (was[index] === is[index]) continue;
        const position = this.positionOfSlot((at << CHUNK_BITS) + index);
        // A row that a filter leaves out stands nowhere.
        if (position >= 0 && !visit(position, was[index]!, is[index]!)) return false;
      }
    }
    return true;
  }
}

function leastCountFor(order: Uint32Array): number {
  let leastCount = leastCountByOrder.get(order);
  if (leastCount === undefined) {
    leastCount = 0;
    for (let index = 0; index < order.length; index++) if (order[index] >= leastCount) leastCount = order[index] + 1;
    leastCountByOrder.set(order, leastCount);
  }
  return leastCount;
}

/** Where each slot stands in `slotOrder`, whose slots are all there. Throws when it lists one twice. */
function positionsOf(slotOrder: Uint32Array, slotCount: number): Int32Array {
  let positions = positionsBySlotOrder.get(slotOrder);
  if (positions === undefined) {
    positions = new Int32Array(slotCount).fill(-1);
    for (let position = 0; position < slotOrder.length; position++) {
      const slot = slotOrder[position];
      if (positions[slot] !== -1) throw new Error(`The order lists a row twice, at ${position}`);
      positions[slot] = position;
    }
    positionsBySlotOrder.set(slotOrder, positions);
  }
  return positions;
}
