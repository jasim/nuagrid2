// A map that is never changed: `set` and `delete` return another one, which
// shares with the first every part they have in common.
//
// Where to use: in the grid's state, for what there can be thousands of, such
// as open levels. A new version copies about log32(size) small nodes, where a
// copied `Map` would copy every entry, and `diff` finds what two versions do
// not share without looking at what they do.
//
// How it works: a hash trie. Five bits of a key's hash pick a child at each
// depth, and a branch holds only the children it has, in the order of their
// bits. Keys whose whole hashes are equal hang in a chain off one leaf.

import type { GridPath, RowId } from "./identity";

/** A path and a row id are strings under their types. */
export type PMapKey = string | number | GridPath | RowId;

type Leaf<K, V> = {
  readonly hash: number;
  readonly key: K;
  readonly value: V;
  /** Another key with the same hash. */
  readonly next: Leaf<K, V> | null;
};
type Branch<K, V> = {
  /** Bit n is set when there is a child for the five bits that spell n. */
  readonly bitmap: number;
  readonly children: readonly Node<K, V>[];
};
type Node<K, V> = Leaf<K, V> | Branch<K, V>;

export type PMapDiff<K, V> = {
  readonly added: readonly (readonly [K, V])[];
  readonly removed: readonly (readonly [K, V])[];
};

export class PMap<K extends PMapKey, V> {
  private constructor(
    private readonly root: Node<K, V> | null,
    readonly size: number,
  ) {}

  private static readonly EMPTY = new PMap<never, never>(null, 0);

  static empty<K extends PMapKey, V>(): PMap<K, V> {
    return PMap.EMPTY as unknown as PMap<K, V>;
  }

  get(key: K): V | undefined {
    return this.leafOf(key)?.value;
  }

  has(key: K): boolean {
    return this.leafOf(key) !== null;
  }

  /** The same map when `key` already has this very value. */
  set(key: K, value: V): PMap<K, V> {
    const leaf = this.leafOf(key);
    if (leaf !== null && Object.is(leaf.value, value)) return this;
    const root = withEntry(this.root, 0, hashOf(key), key, value);
    return new PMap(root, leaf === null ? this.size + 1 : this.size);
  }

  /** The same map when it has no `key`. */
  delete(key: K): PMap<K, V> {
    if (!this.has(key)) return this;
    return this.size === 1 ? PMap.empty() : new PMap(withoutKey(this.root!, 0, hashOf(key), key), this.size - 1);
  }

  forEach(visit: (value: V, key: K) => void): void {
    eachLeaf(this.root, (leaf) => visit(leaf.value, leaf.key));
  }

  /**
   * The entries whose key only this map has, and those whose key only `before`
   * has. A key of both is not reported, whatever its values.
   */
  diff(before: PMap<K, V>): PMapDiff<K, V> {
    const added: [K, V][] = [];
    const removed: [K, V][] = [];
    const compare = (was: Node<K, V> | null, is: Node<K, V> | null): void => {
      if (was === is) return;
      if (was !== null && is !== null && "children" in was && "children" in is) {
        for (let bits = was.bitmap | is.bitmap; bits !== 0; bits &= bits - 1) {
          const bit = bits & -bits;
          compare(childAt(was, bit), childAt(is, bit));
        }
        return;
      }
      eachLeaf(is, (leaf) => {
        if (!before.has(leaf.key)) added.push([leaf.key, leaf.value]);
      });
      eachLeaf(was, (leaf) => {
        if (!this.has(leaf.key)) removed.push([leaf.key, leaf.value]);
      });
    };
    compare(before.root, this.root);
    return { added, removed };
  }

  private leafOf(key: K): Leaf<K, V> | null {
    const hash = hashOf(key);
    let node = this.root;
    for (let shift = 0; node !== null && "children" in node; shift += 5) node = childAt(node, bitOf(hash, shift));
    while (node !== null && node.key !== key) node = node.next;
    return node;
  }
}

function hashOf(name: PMapKey): number {
  const key = name as string | number;
  if (typeof key === "number") return key | 0;
  let hash = 0;
  for (let index = 0; index < key.length; index++) hash = (Math.imul(hash, 31) + key.charCodeAt(index)) | 0;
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

function childAt<K, V>({ bitmap, children }: Branch<K, V>, bit: number): Node<K, V> | null {
  return (bitmap & bit) === 0 ? null : children[indexOf(bitmap, bit)];
}

function withEntry<K, V>(node: Node<K, V> | null, shift: number, hash: number, key: K, value: V): Node<K, V> {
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
function withoutKey<K, V>(node: Node<K, V>, shift: number, hash: number, key: K): Node<K, V> | null {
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

function withoutLink<K, V>(leaf: Leaf<K, V>, key: K): Leaf<K, V> | null {
  if (leaf.key === key) return leaf.next;
  return leaf.next === null ? leaf : { ...leaf, next: withoutLink(leaf.next, key) };
}

function eachLeaf<K, V>(node: Node<K, V> | null, visit: (leaf: Leaf<K, V>) => void): void {
  if (node === null) return;
  if ("children" in node) {
    for (const child of node.children) eachLeaf(child, visit);
    return;
  }
  for (let leaf: Leaf<K, V> | null = node; leaf !== null; leaf = leaf.next) visit(leaf);
}
