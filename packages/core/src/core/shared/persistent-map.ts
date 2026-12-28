// Persistent hash map (HAMT) with structural sharing.
//
// `PersistentMap` is an immutable key-value map backed by a 32-way hash array
// mapped trie. `set` and `delete` never mutate a map in place and instead return a
// new `PersistentMap` that copies only the `O(log32 n)` nodes along the edited
// path and shares all untouched subtrees with the previous version.
//
// Core state maps such as `state.rowsByLevel`, `state.effects`,
// `openLevels.records`, `sync.levels`, and `expansion.exceptionsByPath` can
// hold 10,000+ entries in an expanded master-detail grid, so structural
// sharing avoids O(N) full-map copies on every pure transition and allows
// `diff` to skip identical subtrees by reference equality (`===`). Ordered row
// lists are stored in `core/node-table` instead, because `PersistentMap`
// iterates in hash order rather than insertion order.
//
// Example:
//
//   const before = PersistentMap.empty<Ticket, GridEffect>()
//     .set("outsideChanges", { kind: "outsideChanges" })
//     .set("fetch:1", { kind: "fetch", path: rootPath, stamp: 1 });
//   const after = before
//     .delete("fetch:1")
//     .set("fetch:2", { kind: "fetch", path: rootPath, stamp: 2 });
//
//   before.has("fetch:1"); // true (unchanged; shares untouched subtrees with `after`)
//   after.diff(before);    // { added: [["fetch:2", ...]], removed: [["fetch:1", ...]] }
//
// Caveats:
// - Keys are `string`, `number`, `LevelPath`, or `RowId` compared with `===`.
// - `forEach` and `some` visit entries in hash order, not insertion order.
// - `diff` reports only added and removed keys, ignoring keys present in both
//   maps even if their values differ.

import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";

// ============================================================================
// Types
// ============================================================================

export class PersistentMap<Key extends PersistentMapKey, Value> {
  private constructor(
    private readonly root: Node<Key, Value> | null,
    readonly size: number,
  ) {}

  private static readonly EMPTY = new PersistentMap<never, never>(null, 0);

  static empty<Key extends PersistentMapKey, Value>(): PersistentMap<Key, Value> {
    return PersistentMap.EMPTY as unknown as PersistentMap<Key, Value>;
  }

  get(key: Key): Value | undefined {
    return this.leafOf(key, hashOf(key))?.value;
  }

  has(key: Key): boolean {
    return this.leafOf(key, hashOf(key)) !== null;
  }

  /** Visits every entry in hash order (not insertion order). */
  forEach(visit: (value: Value, key: Key) => void): void {
    eachLeaf(this.root, (leaf) => visit(leaf.value, leaf.key));
  }

  /** Returns `true` if `predicate` holds for at least one entry, stopping at the first match. */
  some(predicate: (value: Value, key: Key) => boolean): boolean {
    return someLeaf(this.root, (leaf) => predicate(leaf.value, leaf.key));
  }

  /**
   * Returns entries whose key is only in `this` (`added`) and entries whose
   * key is only in `before` (`removed`), skipping shared subtrees by `===`.
   * Keys present in both maps are not reported even if their values changed.
   */
  diff(before: PersistentMap<Key, Value>): PersistentMapDiff<Key, Value> {
    const added: [Key, Value][] = [];
    const removed: [Key, Value][] = [];
    const compare = (beforeNode: Node<Key, Value> | null, afterNode: Node<Key, Value> | null): void => {
      if (beforeNode === afterNode) return;
      if (beforeNode !== null && afterNode !== null && "children" in beforeNode && "children" in afterNode) {
        for (let bits = beforeNode.bitmap | afterNode.bitmap; bits !== 0; bits &= bits - 1) {
          const bit = bits & -bits;
          compare(childAt(beforeNode, bit), childAt(afterNode, bit));
        }
        return;
      }
      eachLeaf(afterNode, (leaf) => {
        if (before.leafOf(leaf.key, leaf.hash) === null) added.push([leaf.key, leaf.value]);
      });
      eachLeaf(beforeNode, (leaf) => {
        if (this.leafOf(leaf.key, leaf.hash) === null) removed.push([leaf.key, leaf.value]);
      });
    };
    compare(before.root, this.root);
    return { added, removed };
  }

  /** Returns a new map with `key` mapped to `value`, or returns `this` unchanged when `key` already maps to `value` via `Object.is`. */
  set(key: Key, value: Value): PersistentMap<Key, Value> {
    const hash = hashOf(key);
    const leaf = this.leafOf(key, hash);
    if (leaf !== null && Object.is(leaf.value, value)) return this;
    const root = setEntry(this.root, 0, hash, key, value);
    return new PersistentMap(root, leaf === null ? this.size + 1 : this.size);
  }

  /** Returns a new map without `key`, or returns `this` unchanged when `key` is absent. */
  delete(key: Key): PersistentMap<Key, Value> {
    const hash = hashOf(key);
    if (this.leafOf(key, hash) === null) return this;
    return this.size === 1
      ? PersistentMap.empty()
      : new PersistentMap(deleteKey(this.root!, 0, hash, key), this.size - 1);
  }

  /** `hash` is the hash of `key`, passed in so that no caller hashes a key twice. */
  private leafOf(key: Key, hash: number): Leaf<Key, Value> | null {
    let node = this.root;
    for (let shift = 0; node !== null && "children" in node; shift += 5) node = childAt(node, bitOf(hash, shift));
    while (node !== null && node.key !== key) node = node.next;
    return node;
  }
}

/** Valid key types for `PersistentMap` (`LevelPath` and `RowId` are strings at runtime). */
export type PersistentMapKey = string | number | LevelPath | RowId;

export type PersistentMapDiff<Key, Value> = {
  readonly added: readonly (readonly [Key, Value])[];
  readonly removed: readonly (readonly [Key, Value])[];
};

// ============================================================================
// Internal
// ============================================================================

type Leaf<Key, Value> = {
  readonly hash: number;
  readonly key: Key;
  readonly value: Value;
  /** Another key with the same hash. */
  readonly next: Leaf<Key, Value> | null;
};
type Branch<Key, Value> = {
  /** Bit n is set when there is a child for the five bits that spell n. */
  readonly bitmap: number;
  readonly children: readonly Node<Key, Value>[];
};
type Node<Key, Value> = Leaf<Key, Value> | Branch<Key, Value>;

function hashOf(key: PersistentMapKey): number {
  // A `LevelPath` or `RowId` is a string at run time.
  const encoded = key as string | number;
  if (typeof encoded === "number") return encoded | 0;
  let hash = 0;
  for (let index = 0; index < encoded.length; index++) hash = (Math.imul(hash, 31) + encoded.charCodeAt(index)) | 0;
  return hash;
}

function bitOf(hash: number, shift: number): number {
  return 1 << ((hash >>> shift) & 31);
}

/** Where the child for `bit` is, or would go: after the children for the lower bits. */
function indexOf(bitmap: number, bit: number): number {
  let bits = bitmap & (bit - 1);
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function childAt<Key, Value>({ bitmap, children }: Branch<Key, Value>, bit: number): Node<Key, Value> | null {
  return (bitmap & bit) === 0 ? null : children[indexOf(bitmap, bit)];
}

function setEntry<Key, Value>(
  node: Node<Key, Value> | null,
  shift: number,
  hash: number,
  key: Key,
  value: Value,
): Node<Key, Value> {
  if (node === null) return { hash, key, value, next: null };
  if (!("children" in node)) {
    if (node.hash === hash) return { hash, key, value, next: deleteKeyFromLeaf(node, key) };
    const parent = { bitmap: bitOf(node.hash, shift), children: [node] };
    return setEntry(parent, shift, hash, key, value);
  }
  const bit = bitOf(hash, shift);
  const index = indexOf(node.bitmap, bit);
  const children = node.children.slice();
  const child = setEntry(childAt(node, bit), shift + 5, hash, key, value);
  children.splice(index, (node.bitmap & bit) === 0 ? 0 : 1, child);
  return { bitmap: node.bitmap | bit, children };
}

/** `node` without `key`, which it has. */
function deleteKey<Key, Value>(node: Node<Key, Value>, shift: number, hash: number, key: Key): Node<Key, Value> | null {
  if (!("children" in node)) return deleteKeyFromLeaf(node, key);
  const bit = bitOf(hash, shift);
  const index = indexOf(node.bitmap, bit);
  const child = deleteKey(node.children[index], shift + 5, hash, key);
  const children = node.children.slice();
  if (child === null) children.splice(index, 1);
  else children[index] = child;
  if (children.length === 0) return null;
  // A branch over one leaf says no more than the leaf.
  if (children.length === 1 && !("children" in children[0])) return children[0];
  return { bitmap: child === null ? node.bitmap & ~bit : node.bitmap, children };
}

function deleteKeyFromLeaf<Key, Value>(leaf: Leaf<Key, Value>, key: Key): Leaf<Key, Value> | null {
  if (leaf.key === key) return leaf.next;
  return leaf.next === null ? leaf : { ...leaf, next: deleteKeyFromLeaf(leaf.next, key) };
}

function eachLeaf<Key, Value>(node: Node<Key, Value> | null, visit: (leaf: Leaf<Key, Value>) => void): void {
  if (node === null) return;
  if ("children" in node) {
    for (const child of node.children) eachLeaf(child, visit);
    return;
  }
  for (let leaf: Leaf<Key, Value> | null = node; leaf !== null; leaf = leaf.next) visit(leaf);
}

function someLeaf<Key, Value>(node: Node<Key, Value> | null, predicate: (leaf: Leaf<Key, Value>) => boolean): boolean {
  if (node === null) return false;
  if ("children" in node) return node.children.some((child) => someLeaf(child, predicate));
  for (let leaf: Leaf<Key, Value> | null = node; leaf !== null; leaf = leaf.next) if (predicate(leaf)) return true;
  return false;
}
