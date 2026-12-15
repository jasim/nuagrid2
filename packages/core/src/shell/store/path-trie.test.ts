import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { createPathTrie } from "./path-trie";

// Concrete examples, plus what the reference model in path-trie.fc.test.ts
// (`pnpm test:fc`) cannot see: changes made during a visit, and memory released
// after a delete.

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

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

  it("stops visiting remaining entries if clear runs mid-visit", () => {
    const trie = createPathTrie<string>();
    trie.set(["a", "1"], "one");
    trie.set(["a", "2"], "two");
    trie.set(["b", "1"], "other");

    const visited: string[] = [];
    trie.visitPrefix([], (value) => {
      visited.push(value);
      trie.clear();
    });

    expect(visited).toEqual(["one"]);
    expect(trie.size()).toBe(0);
  });

  it("releases a deleted entry's empty branch but keeps branches still in use", async () => {
    const trie = createPathTrie<string>();
    // Object segments, so the garbage collector shows whether the trie still
    // holds the branch. Built in a function so no local variable keeps them.
    const addEntry = () => {
      const row = {};
      const path = ["cell", row, "name"];
      trie.set(path, "value");
      return { row: new WeakRef(row), remove: () => trie.delete(path) };
    };
    const removeAndForget = (): WeakRef<object> => {
      const { row, remove } = addEntry();
      expect(remove()).toBe(true);
      return row;
    };

    const kept = addEntry().row;
    const released = removeAndForget();

    // A WeakRef keeps its target alive until the current task ends.
    await new Promise((resolve) => setTimeout(resolve, 0));
    collectGarbage();

    expect(released.deref()).toBeUndefined();
    expect(kept.deref()).toBeDefined();
    expect(trie.size()).toBe(1);
  });
});
