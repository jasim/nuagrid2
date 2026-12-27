// PersistentMap — Persistent hash map (HAMT) with structural sharing.
//
// `PersistentMap` is an immutable key-value map backed by a hash array mapped trie
// (the same data structure behind Clojure's hash maps). `set` and `delete`
// never mutate a map in place; they return a new `PersistentMap` that shares every
// unchanged part of the tree with the previous version.
//
// ## Why the grid needs it
//
// The grid core is a pure `transition(state) -> nextState` function, so it
// cannot mutate maps inside `state`. At first glance, maps of "open levels" or
// "active effects" might look small—but in a master-detail grid with
// `areDetailsExpandedByDefault: true` and 10,000 parent rows, every expanded row opens its
// own detail level. That puts 10,000+ entries into maps like
// `state.rowsByLevel` and `state.effects` (every level whose rows are being fetched
// holds a `"fetch"` effect).
//
// Cloning a plain JS `Map` on each transition would copy all 10,000 entries on
// every update, turning initial load (~10,000 sequential fetch
// transitions) into O(N^2) work (~100M+ entry copies) and making a single row
// collapse clone thousands of untouched entries.
//
// ## How it works
//
// Instead of one flat table that must be copied whole, a HAMT buckets entries
// into a shallow tree of tiny arrays (at most 32 children per branch: depth 3
// holds 32,768 entries; depth 4 holds ~1,000,000). At each depth, 5 bits
// (2^5 = 32) of the key's 32-bit hash pick a child, and each branch stores only
// the children it has, packed in bit order via a bitmap. Keys whose full 32-bit
// hashes collide hang in a chain off one leaf.
//
// Updating one key copies only the ~3–4 small branch nodes on the path from the
// root to that key (O(log32 N)); every other branch is shared by reference.
//
// ## How the grid uses it (and what it is not for)
//
// - **One `PersistentMap` per module, not one giant map:** `GridState` holds several
//   independent `PersistentMap`s—e.g. `state.rowsByLevel` (`PersistentMap<LevelPath, ListedRows>`),
//   `state.effects` (`PersistentMap<Ticket, GridEffect>`), `openLevels.records`,
//   `sync.levels`, and `expansion.exceptionsByPath`—each keyed by an ID (`LevelPath`,
//   `RowId`, or `Ticket`).
// - **Not for ordered row lists:** A level's rows live in a node table
//   (`core/node-table`), because `PersistentMap` iterates in hash order, not insertion
//   order.
// - **Declarative effect diffing:** Unlike `notices` and `invalidation` (one-shot
//   events returned directly by `transition`), `state.effects` declares what
//   outside work should currently be running. After a transition, the shell
//   calls `wanted.diff(runningEffects)`. Whenever two subtrees are the same
//   object reference (`beforeNode === afterNode`), `diff` skips the entire subtree without
//   looking inside—so finding what to start (`added`) and cancel (`removed`)
//   walks only the changed paths instead of scanning all running effects.
//
// ## Example
//
//   const before = PersistentMap.empty<Ticket, GridEffect>()
//     .set("outsideChanges", { kind: "outsideChanges" })
//     .set("fetch:1", { kind: "fetch", level: 1, stamp: 1 });
//   const after = before
//     .delete("fetch:1")
//     .set("fetch:2", { kind: "fetch", level: 1, stamp: 2 });
//
//   before.has("fetch:1"); // true (unchanged; shares untouched subtrees with `after`)
//   after.diff(before);    // { added: [["fetch:2", ...]], removed: [["fetch:1", ...]] }
//
// ## Caveats
//
// - Keys are strings or numbers compared with `===` (including branded
//   `LevelPath` and `RowId`).
// - `forEach` visits entries in hash order, not insertion order.
// - `diff` reports only added and removed keys; keys present in both maps are
//   ignored even if their values changed.
// - No transients (no temporary mutable mode for bulk building).

import type { LevelPath } from "./level-path";
import type { RowId } from "./row-id";

/** A path and a row id are strings under their types. */
export type PersistentMapKey = string | number | LevelPath | RowId;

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

export type PersistentMapDiff<Key, Value> = {
  readonly added: readonly (readonly [Key, Value])[];
  readonly removed: readonly (readonly [Key, Value])[];
};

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

  /** The same map when `key` already has this very value. */
  set(key: Key, value: Value): PersistentMap<Key, Value> {
    const hash = hashOf(key);
    const leaf = this.leafOf(key, hash);
    if (leaf !== null && Object.is(leaf.value, value)) return this;
    const root = withEntry(this.root, 0, hash, key, value);
    return new PersistentMap(root, leaf === null ? this.size + 1 : this.size);
  }

  /** The same map when it has no `key`. */
  delete(key: Key): PersistentMap<Key, Value> {
    const hash = hashOf(key);
    if (this.leafOf(key, hash) === null) return this;
    return this.size === 1
      ? PersistentMap.empty()
      : new PersistentMap(withoutKey(this.root!, 0, hash, key), this.size - 1);
  }

  forEach(visit: (value: Value, key: Key) => void): void {
    eachLeaf(this.root, (leaf) => visit(leaf.value, leaf.key));
  }

  /** Whether `predicate` holds for an entry. Looks no further than the first for which it does. */
  some(predicate: (value: Value, key: Key) => boolean): boolean {
    return someLeaf(this.root, (leaf) => predicate(leaf.value, leaf.key));
  }

  /**
   * The entries whose key only this map has, and those whose key only `before`
   * has. A key of both is not reported, whatever its values.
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

  /** `hash` is the hash of `key`, passed in so that no caller hashes a key twice. */
  private leafOf(key: Key, hash: number): Leaf<Key, Value> | null {
    let node = this.root;
    for (let shift = 0; node !== null && "children" in node; shift += 5) node = childAt(node, bitOf(hash, shift));
    while (node !== null && node.key !== key) node = node.next;
    return node;
  }
}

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

function withEntry<Key, Value>(
  node: Node<Key, Value> | null,
  shift: number,
  hash: number,
  key: Key,
  value: Value,
): Node<Key, Value> {
  if (node === null) return { hash, key, value, next: null };
  if (!("children" in node)) {
    if (node.hash === hash) return { hash, key, value, next: withoutLink(node, key) };
    const parent = { bitmap: bitOf(node.hash, shift), children: [node] };
    return withEntry(parent, shift, hash, key, value);
  }
  const bit = bitOf(hash, shift);
  const index = indexOf(node.bitmap, bit);
  const children = node.children.slice();
  const child = withEntry(childAt(node, bit), shift + 5, hash, key, value);
  children.splice(index, (node.bitmap & bit) === 0 ? 0 : 1, child);
  return { bitmap: node.bitmap | bit, children };
}

/** `node` without `key`, which it has. */
function withoutKey<Key, Value>(
  node: Node<Key, Value>,
  shift: number,
  hash: number,
  key: Key,
): Node<Key, Value> | null {
  if (!("children" in node)) return withoutLink(node, key);
  const bit = bitOf(hash, shift);
  const index = indexOf(node.bitmap, bit);
  const child = withoutKey(node.children[index], shift + 5, hash, key);
  const children = node.children.slice();
  if (child === null) children.splice(index, 1);
  else children[index] = child;
  if (children.length === 0) return null;
  // A branch over one leaf says no more than the leaf.
  if (children.length === 1 && !("children" in children[0])) return children[0];
  return { bitmap: child === null ? node.bitmap & ~bit : node.bitmap, children };
}

function withoutLink<Key, Value>(leaf: Leaf<Key, Value>, key: Key): Leaf<Key, Value> | null {
  if (leaf.key === key) return leaf.next;
  return leaf.next === null ? leaf : { ...leaf, next: withoutLink(leaf.next, key) };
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
