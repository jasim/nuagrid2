// A mutable tree-based map (`PathTrie`) keyed by sequences of path segments
// (for example, `["level", 1, "cell", "r1", "c1"]`) that supports fast lookup
// both by exact path and by shared prefix.
//
// Background:
// Many grid resources are naturally hierarchical—a grid contains levels, levels
// contain rows, and rows contain cells. Sometimes you need one exact item (a
// single cell's subscription), and sometimes you need every item under a shared
// ancestor (all subscribed cells in a row, or every subscription in a level).
// A plain `Map` keyed by a string cannot answer "give me everything under this
// prefix" without scanning every entry in the entire map.
//
// Prefixes are for reporting changes. Subscriptions do not nest (see
// `selectors/topics.ts`).
//
// Where to use:
// - In the runtime shell for indexing hierarchical, mutable resources such as
//   topic subscriptions (`snapshot-store.ts`).
// - Not for immutable grid state (which uses persistent maps for structural
//   sharing and diffing between versions).
//
// How it works:
// - Each node holds `{ hasValue, value, children: Map<Segment, Node> | null }`.
//   `hasValue` is tracked separately so storing `undefined` works cleanly.
// - Exact operations (`get`, `has`, `set`, `delete`) walk one map lookup per
//   path segment—O(path length), independent of how many items are stored.
// - `delete` and `deletePrefix` remove empty ancestor nodes back up to the
//   root so unmounting rows or levels leaves no empty branches in memory.
// - `visitPrefix(prefix, visit)` jumps to the node for `prefix` and walks only
//   that subtree, snapshotting each node's children so items added during the
//   walk wait for the next pass while items deleted during the walk are skipped.
//
// Why it is designed this way:
// - Fast prefix queries without scanning the whole map: invalidating a row or
//   level visits only the entries actually stored under that prefix.
// - General-purpose: keeps tree indexing and empty-branch pruning in one small
//   reusable data structure instead of hand-coding nested maps (`byLevel` ->
//   `byRow` -> `byCol`) or allocating concatenated string keys on every lookup.
// - Mutable `Map` nodes: subscriptions mount and unmount rapidly as the user
//   scrolls, and the registry is never diffed across versions, so mutating in
//   place avoids unnecessary node allocations.

export type PathTrie<Value, Segment = unknown> = {
  get(path: readonly Segment[]): Value | undefined;
  has(path: readonly Segment[]): boolean;
  set(path: readonly Segment[], value: Value): void;
  delete(path: readonly Segment[]): boolean;
  deletePrefix(prefix: readonly Segment[]): number;
  visitPrefix(prefix: readonly Segment[], visit: (value: Value) => void): void;
  clear(): void;
  size(): number;
};

type TrieNode<Value, Segment> = {
  hasValue: boolean;
  value: Value | undefined;
  children: Map<Segment, TrieNode<Value, Segment>> | null;
};

function createTrieNode<Value, Segment>(): TrieNode<Value, Segment> {
  return { hasValue: false, value: undefined, children: null };
}

function isEmpty<Value, Segment>(node: TrieNode<Value, Segment>): boolean {
  return !node.hasValue && (node.children === null || node.children.size === 0);
}

// Clears a subtree in place so any in-flight visitPrefix snapshot skips
// removed nodes immediately, and returns the number of values removed.
function clearSubtree<Value, Segment>(node: TrieNode<Value, Segment>): number {
  let removed = 0;
  if (node.hasValue) {
    node.hasValue = false;
    node.value = undefined;
    removed++;
  }
  if (node.children !== null) {
    for (const child of node.children.values()) {
      removed += clearSubtree(child);
    }
    node.children = null;
  }
  return removed;
}

function visitSubtree<Value, Segment>(node: TrieNode<Value, Segment>, visit: (value: Value) => void): void {
  if (node.hasValue) {
    visit(node.value as Value);
  }
  if (node.children !== null && node.children.size > 0) {
    // Snapshot children so entries added during traversal wait for the next
    // pass, while entries deleted during traversal are skipped via hasValue.
    for (const child of Array.from(node.children.values())) {
      visitSubtree(child, visit);
    }
  }
}

export function createPathTrie<Value, Segment = unknown>(): PathTrie<Value, Segment> {
  const root = createTrieNode<Value, Segment>();
  let count = 0;

  function findNode(path: readonly Segment[]): TrieNode<Value, Segment> | null {
    let current = root;
    for (let i = 0; i < path.length; i++) {
      if (current.children === null) return null;
      const next = current.children.get(path[i]);
      if (!next) return null;
      current = next;
    }
    return current;
  }

  function pruneTrail(parents: TrieNode<Value, Segment>[], segments: Segment[], leaf: TrieNode<Value, Segment>): void {
    let current = leaf;
    for (let i = parents.length - 1; i >= 0; i--) {
      if (!isEmpty(current)) break;
      const parent = parents[i];
      const children = parent.children;
      if (children !== null) {
        children.delete(segments[i]);
        if (children.size === 0) {
          parent.children = null;
        }
      }
      current = parent;
    }
  }

  return {
    get(path) {
      const node = findNode(path);
      return node !== null && node.hasValue ? node.value : undefined;
    },

    has(path) {
      const node = findNode(path);
      return node !== null && node.hasValue;
    },

    set(path, value) {
      let current = root;
      for (let i = 0; i < path.length; i++) {
        const segment = path[i];
        if (current.children === null) {
          current.children = new Map();
        }
        let next = current.children.get(segment);
        if (!next) {
          next = createTrieNode();
          current.children.set(segment, next);
        }
        current = next;
      }
      if (!current.hasValue) {
        current.hasValue = true;
        count++;
      }
      current.value = value;
    },

    delete(path) {
      const parents: TrieNode<Value, Segment>[] = [];
      const segments: Segment[] = [];
      let current = root;

      for (let i = 0; i < path.length; i++) {
        if (current.children === null) return false;
        const segment = path[i];
        const next = current.children.get(segment);
        if (!next) return false;
        parents.push(current);
        segments.push(segment);
        current = next;
      }

      if (!current.hasValue) return false;

      current.hasValue = false;
      current.value = undefined;
      count--;

      pruneTrail(parents, segments, current);
      return true;
    },

    deletePrefix(prefix) {
      if (prefix.length === 0) {
        const removed = clearSubtree(root);
        count -= removed;
        return removed;
      }

      const parents: TrieNode<Value, Segment>[] = [];
      const segments: Segment[] = [];
      let current = root;

      for (let i = 0; i < prefix.length; i++) {
        if (current.children === null) return 0;
        const segment = prefix[i];
        const next = current.children.get(segment);
        if (!next) return 0;
        parents.push(current);
        segments.push(segment);
        current = next;
      }

      const removed = clearSubtree(current);
      count -= removed;
      pruneTrail(parents, segments, current);
      return removed;
    },

    visitPrefix(prefix, visit) {
      const node = findNode(prefix);
      if (node === null) return;
      visitSubtree(node, visit);
    },

    clear() {
      clearSubtree(root);
      count = 0;
    },

    size() {
      return count;
    },
  };
}
