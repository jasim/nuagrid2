import { describe, expect, it } from "vitest";
import { createPathTrie } from "./path-trie";

describe("PathTrie", () => {
  it("supports basic get, has, set, overwrite, delete, and size", () => {
    const trie = createPathTrie<string>();
    expect(trie.size()).toBe(0);
    expect(trie.get(["grid"])).toBeUndefined();
    expect(trie.has(["grid"])).toBe(false);

    trie.set(["grid"], "root");
    trie.set(["level", 1, "cell", "r1", "c1"], "v1");
    trie.set(["level", 1, "cell", "r1", "c2"], "v2");

    expect(trie.size()).toBe(3);
    expect(trie.get(["grid"])).toBe("root");
    expect(trie.get(["level", 1, "cell", "r1", "c1"])).toBe("v1");
    expect(trie.has(["level", 1, "cell", "r1"])).toBe(false);

    // Overwriting keeps size unchanged.
    trie.set(["level", 1, "cell", "r1", "c1"], "v1-updated");
    expect(trie.size()).toBe(3);
    expect(trie.get(["level", 1, "cell", "r1", "c1"])).toBe("v1-updated");

    // Deleting an internal node without a value returns false.
    expect(trie.delete(["level", 1])).toBe(false);
    expect(trie.delete(["missing"])).toBe(false);
    expect(trie.size()).toBe(3);

    expect(trie.delete(["level", 1, "cell", "r1", "c1"])).toBe(true);
    expect(trie.delete(["level", 1, "cell", "r1", "c1"])).toBe(false);
    expect(trie.size()).toBe(2);
    expect(trie.has(["level", 1, "cell", "r1", "c1"])).toBe(false);
    expect(trie.get(["level", 1, "cell", "r1", "c2"])).toBe("v2");
  });

  it("distinguishes an explicitly stored undefined value from an absent path", () => {
    const trie = createPathTrie<string | undefined>();
    expect(trie.has(["a"])).toBe(false);

    trie.set(["a"], undefined);
    expect(trie.has(["a"])).toBe(true);
    expect(trie.get(["a"])).toBeUndefined();
    expect(trie.size()).toBe(1);

    const visited: Array<string | undefined> = [];
    trie.visitPrefix(["a"], (value) => visited.push(value));
    expect(visited).toEqual([undefined]);

    expect(trie.delete(["a"])).toBe(true);
    expect(trie.has(["a"])).toBe(false);
    expect(trie.size()).toBe(0);
  });

  it("supports the empty path alongside nested paths", () => {
    const trie = createPathTrie<string>();
    trie.set([], "empty");
    trie.set(["a"], "a");

    expect(trie.size()).toBe(2);
    expect(trie.get([])).toBe("empty");
    expect(trie.has([])).toBe(true);

    const visited: string[] = [];
    trie.visitPrefix([], (v) => visited.push(v));
    expect(visited).toEqual(["empty", "a"]);

    expect(trie.delete([])).toBe(true);
    expect(trie.has([])).toBe(false);
    expect(trie.get(["a"])).toBe("a");
    expect(trie.size()).toBe(1);
  });

  it("visits exact and prefix subtrees matching topic wildcards", () => {
    const trie = createPathTrie<string>();
    trie.set(["grid"], "grid");
    trie.set(["level", 1, "level"], "l1:meta");
    trie.set(["level", 1, "row", "r1"], "l1:r1");
    trie.set(["level", 1, "row", "r2"], "l1:r2");
    trie.set(["level", 1, "cell", "r1", "c1"], "l1:r1:c1");
    trie.set(["level", 1, "cell", "r1", "c2"], "l1:r1:c2");
    trie.set(["level", 1, "cell", "r2", "c1"], "l1:r2:c1");
    trie.set(["level", 2, "row", "r1"], "l2:r1");

    const collect = (prefix: readonly unknown[]) => {
      const out: string[] = [];
      trie.visitPrefix(prefix, (v) => out.push(v));
      return out;
    };

    expect(collect(["level", 1, "cell", "r1"])).toEqual(["l1:r1:c1", "l1:r1:c2"]);
    expect(collect(["level", 1, "row"])).toEqual(["l1:r1", "l1:r2"]);
    expect(collect(["level", 1, "cell"])).toEqual([
      "l1:r1:c1",
      "l1:r1:c2",
      "l1:r2:c1",
    ]);
    expect(collect(["level", 1])).toEqual([
      "l1:meta",
      "l1:r1",
      "l1:r2",
      "l1:r1:c1",
      "l1:r1:c2",
      "l1:r2:c1",
    ]);
    expect(collect(["level", 99])).toEqual([]);
  });

  it("deletes a value on a parent node without disturbing its descendants", () => {
    const trie = createPathTrie<string>();
    trie.set(["a"], "parent");
    trie.set(["a", "b"], "child");

    expect(trie.delete(["a"])).toBe(true);
    expect(trie.has(["a"])).toBe(false);
    expect(trie.get(["a", "b"])).toBe("child");
    expect(trie.size()).toBe(1);
  });

  it("deletes entire prefixes and leaves siblings untouched", () => {
    const trie = createPathTrie<string>();
    trie.set(["level", 1, "row", "r1"], "l1:r1");
    trie.set(["level", 1, "cell", "r1", "c1"], "l1:r1:c1");
    trie.set(["level", 1, "cell", "r1", "c2"], "l1:r1:c2");
    trie.set(["level", 2, "row", "r1"], "l2:r1");

    expect(trie.deletePrefix(["level", 99])).toBe(0);
    expect(trie.deletePrefix(["level", 1])).toBe(3);
    expect(trie.size()).toBe(1);
    expect(trie.has(["level", 1, "row", "r1"])).toBe(false);
    expect(trie.get(["level", 2, "row", "r1"])).toBe("l2:r1");

    expect(trie.deletePrefix([])).toBe(1);
    expect(trie.size()).toBe(0);
  });

  it("handles mutations during visitPrefix with turn-snapshot semantics", () => {
    const trie = createPathTrie<string>();
    trie.set(["a", "1"], "one");
    trie.set(["a", "2"], "two");
    trie.set(["a", "3"], "three");

    const visited: string[] = [];
    trie.visitPrefix(["a"], (value) => {
      visited.push(value);
      if (value === "one") {
        // Removing a later sibling suppresses it in this pass.
        trie.delete(["a", "2"]);
        // Adding a new sibling waits until the next pass.
        trie.set(["a", "4"], "four");
      }
    });

    expect(visited).toEqual(["one", "three"]);

    const secondPass: string[] = [];
    trie.visitPrefix(["a"], (value) => secondPass.push(value));
    expect(secondPass).toEqual(["one", "three", "four"]);
  });

  it("stops visiting remaining entries if clear or deletePrefix runs mid-visit", () => {
    const trie = createPathTrie<string>();
    trie.set(["a", "1"], "one");
    trie.set(["a", "2"], "two");
    trie.set(["b", "1"], "other");

    const visited: string[] = [];
    trie.visitPrefix([], (value) => {
      visited.push(value);
      if (value === "one") {
        trie.deletePrefix(["a"]);
      }
    });
    expect(visited).toEqual(["one", "other"]);

    trie.set(["b", "2"], "other-two");
    const afterClear: string[] = [];
    trie.visitPrefix([], (value) => {
      afterClear.push(value);
      trie.clear();
    });
    expect(afterClear).toEqual(["other"]);
    expect(trie.size()).toBe(0);
  });
});
