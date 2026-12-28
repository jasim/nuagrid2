// Internal copy-on-write storage backing `NodeTable` and `NodeArrangement`
// (imported only within `core/node-table`).
//
// Storing immutable tables as flat arrays would copy the entire array on every
// edit and scan every row to diff versions. Instead, `NodeStorage` separates
// slot allocation, chunk storage, and row order:
// - `Slot`: fixed numeric ID assigned to a row for its lifetime (removed slots
//   are set to `null`).
// - `chunks`: 1,024-element arrays indexed by `Slot` holding references to
//   `RowNode` objects. Editing a row clones only the touched chunk and shares
//   the rest, so diffs skip untouched chunks with one `===` check.
// - `slotOrder`: a single `Uint32Array` of slots in listed order, or `null`
//   when position equals slot. Sorting, filtering, inserting, or removing
//   builds a new `slotOrder` without moving entries in `chunks`. Keep
//   `slotOrder` as one flat typed array (see `docs/performance.md`).
//
// Derived indexes (`SlotIndex` for `rowKey -> slot` and `positionsBySlotOrder`
// for `slot -> position`) are built lazily and shared across sibling versions.
// Because a shared `SlotIndex` accumulates slots from newer or sibling
// versions, every lookup checks that the slot still holds that `rowKey` in the
// querying `NodeStorage`, so versions stay isolated in behavior.

import type { RowKey, RowNode } from "../shared";
import type { ArrangementRule, NodeArrangement } from "./node-arrangement";
import type { NodeTable } from "./node-table";

// ============================================================================
// Types
// ============================================================================

export class NodeStorage {
  private constructor(
    private readonly chunks: readonly Chunk[],
    /** Total allocated slots, including slots whose rows were later removed. */
    readonly slotCount: number,
    /** Listed slot order, or `null` when every row sits at `position === slot`. */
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

  /** Returns the slot holding `rowKey` in `chunks` (even if excluded by `slotOrder`), or `undefined` if absent. */
  slotOf(rowKey: RowKey): Slot | undefined {
    const found = this.index.findSlotsByKey(rowKey, (visit) => this.forEachSlot(visit));
    return (typeof found === "number" ? [found] : found)?.find((slot) => this.nodeIn(slot)?.rowKey === rowKey);
  }

  /** Returns the listed position of `slot`, or `-1` if `slotOrder` excludes it or `slot` only exists in a newer version. */
  positionOfSlot(slot: Slot): number {
    if (this.slotOrder === null) return slot < this.slotCount ? slot : -1;
    return positionsOf(this.slotOrder)[slot] ?? -1;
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

  /** Returns every slot whose `RowNode` reference differs between `before` and `this`, or `null` if more than `limit` slots differ. */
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

  /** Returns the first position whose slot differs from `before` (assuming equal `count`), or `-1` if all positions hold the same slots. */
  firstMovedPositionSince(before: NodeStorage): number {
    if (this.slotOrder === before.slotOrder) return -1;
    for (let position = 0; position < this.count; position++)
      if (this.slotAt(position) !== before.slotAt(position)) return position;
    return -1;
  }

  /**
   * Calls `predicate(position, nodeBefore, nodeAfter)` for every position
   * whose `RowNode` reference differs from `before` (assuming equal `count`),
   * stopping on the first `false`. Pass `isSameSlotOrder: true` when
   * `firstMovedPositionSince(before) === -1`.
   *
   * When both storages share a `SlotIndex` and have equal slot orders, walks
   * only differing chunks via `slotsChangedSince` instead of scanning every
   * row. Checking equal slot contents (rather than `slotOrder === before.slotOrder`)
   * matters after a save, because the grid's table and the data source's table
   * hold equal orders in two separate `Uint32Array` instances.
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
      // Skip slots excluded by an arrangement's `slotOrder`.
      const position = this.positionOfSlot(slot);
      if (position >= 0 && !predicate(position, before.nodeIn(slot)!, this.nodeIn(slot)!)) return false;
    }
    return true;
  }

  /** Returns a copy with each position in `replaced` overwritten by a new `RowNode` carrying the same `rowKey`. */
  replaceNodesAt(replaced: ReadonlyMap<number, RowNode>): NodeStorage {
    const chunks = this.replaceNodesInChunks(replaced);
    return new NodeStorage(chunks, this.slotCount, this.slotOrder, this.index);
  }

  update({ replaced, removed, insertedBefore }: StorageUpdate): NodeStorage {
    let insertedCount = 0;
    for (const nodes of insertedBefore.values()) insertedCount += nodes.length;
    const count = this.count - removed.size + insertedCount;
    // Removed slots are never reused and `SlotIndex` grows across sibling versions, so rebuild compactly once
    // `canServe` fails. Also rebuild when `this.count === 0` so the shared empty `NO_NODES` never accumulates keys.
    if (this.count === 0 || !this.index.canServe(count, insertedCount))
      return this.rebuilt({ replaced, removed, insertedBefore });

    const changed = new Map<number, RowNode | null>(replaced);
    for (const position of removed) changed.set(position, null);
    const chunks = this.replaceNodesInChunks(changed);
    for (const nodes of insertedBefore.values()) for (const { rowKey } of nodes) this.clearSlotOf(rowKey, chunks);

    // Clone the tail chunk before appending so an earlier sibling version sharing that chunk is not mutated.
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

  /** Returns a view over the same chunks with a different `slotOrder` (each listed slot must be valid and unique). */
  setSlotOrder(slotOrder: Uint32Array | null): NodeStorage {
    return slotOrder === this.slotOrder ? this : new NodeStorage(this.chunks, this.slotCount, slotOrder, this.index);
  }

  /**
   * Maps each node through `getHeldNode`, reusing whole chunks from `held`
   * wherever `this` shares the chunk reference with `before`.
   */
  holdNodes(before: NodeStorage, held: NodeStorage, getHeldNode: (node: RowNode) => RowNode): NodeStorage {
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

  private forEachSlot(visit: (node: RowNode, slot: Slot) => void): void {
    for (let slot = 0; slot < this.slotCount; slot++) {
      const node = this.nodeIn(slot);
      if (node) visit(node, slot);
    }
  }

  /** Copies the chunks that hold the `replaced` positions and puts the new nodes there (`null` for a removed row). Every other chunk is shared. */
  private replaceNodesInChunks(replaced: ReadonlyMap<number, RowNode | null>): (RowNode | null)[][] {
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

  /** Clears any existing slot holding `rowKey` in `chunks` before inserting it into a new slot (needed when a row was excluded by an arrangement's `slotOrder` but still occupied a slot in `chunks`). */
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
}

/** Internal backing class for `NodeArrangement`. */
export class Arrangement {
  constructor(
    readonly rule: ArrangementRule,
    readonly storage: NodeStorage,
    /** Snapshot of `storage` where held rows still carry the `RowNode` values they were last placed by. */
    readonly storageAsPlaced: NodeStorage,
    readonly included: NodeStorage,
  ) {}
}

/** Normalized batch of changes to apply to a `NodeStorage` (a position is never both replaced and removed). */
export type StorageUpdate = {
  readonly replaced: ReadonlyMap<number, RowNode>;
  readonly removed: ReadonlySet<number>;
  /** Nodes to insert before each position (`storage.count` appends at the end). */
  readonly insertedBefore: ReadonlyMap<number, readonly RowNode[]>;
};

export type Slot = number;

// ============================================================================
// Constructors
// ============================================================================

/** Brands a `NodeStorage` as an opaque `NodeTable` for external callers. */
export function asNodeTable(storage: NodeStorage): NodeTable {
  return storage as unknown as NodeTable;
}

// ============================================================================
// Reads
// ============================================================================

/** Unwraps the `NodeStorage` to read from `nodes` (for a `NodeArrangement`, returns its `included` storage). */
export function storageOf(nodes: NodeTable | NodeArrangement): NodeStorage {
  const kept: unknown = nodes;
  return kept instanceof Arrangement ? kept.included : (kept as NodeStorage);
}

// ============================================================================
// Internal
// ============================================================================

/** 1,024-element chunk of `RowNode` references (`null` where a row was removed). */
type Chunk = readonly (RowNode | null)[];

const CHUNK_BITS = 10;
const CHUNK_SIZE = 1 << CHUNK_BITS;
const CHUNK_MASK = CHUNK_SIZE - 1;

/**
 * Append-only `rowKey -> Slot` index shared across versions derived from one
 * root table. Callers must verify that any returned slot holds the queried
 * `rowKey` in their own `chunks`, because sibling versions can assign the same
 * slot or key differently.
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
   * Returns `true` when a table of `nodeCount` rows can keep sharing this index
   * after adding `addedCount` slots. Bounds total accumulated slots so dead
   * sibling versions do not bloat memory indefinitely (`CHUNK_SIZE` gives small
   * tables headroom).
   */
  canServe(nodeCount: number, addedCount: number): boolean {
    const slotCount = this.startingCount + this.addedCount + addedCount;
    return slotCount <= 2 * Math.min(this.startingCount, nodeCount) + CHUNK_SIZE;
  }

  /** Returns the candidate slot(s) for `rowKey`, lazily populating the map via `forEachSlot` on first lookup. */
  findSlotsByKey(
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
    // Two sibling versions branched from the same base can allocate the same slot number for the same key.
    if (slots.includes(slot)) return;
    this.addedCount++;
    this.slotsByKey!.set(rowKey, slots.length === 0 ? slot : [...slots, slot]);
  }
}

/** Lazily cached `slot -> position` lookup tables keyed by `slotOrder` identity (`-1` for absent slots). */
const positionsBySlotOrder = new WeakMap<Uint32Array, Int32Array>();

/** Builds and caches the `slot -> position` table for `slotOrder` (depends only on `slotOrder` so it can be cached safely in a `WeakMap`). */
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
