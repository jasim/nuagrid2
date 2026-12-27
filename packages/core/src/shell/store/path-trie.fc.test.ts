import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createPathTrie } from "./path-trie";

type Segment = string | number;
type Path = readonly Segment[];

type TrieOperation =
  | { kind: "set"; path: Path; value: number }
  | { kind: "delete"; path: Path }
  | { kind: "deletePrefix"; prefix: Path }
  | { kind: "visitPrefix"; prefix: Path }
  | { kind: "clear" };

const generatedSegment: fc.Arbitrary<Segment> = fc.oneof(
  fc.constantFrom("grid", "level", "row", "cell", "r1", "r2", "c1", "c2"),
  fc.constantFrom(0, 1, 2),
);

const generatedPath: fc.Arbitrary<Path> = fc.array(generatedSegment, { maxLength: 4 });

const generatedOperation: fc.Arbitrary<TrieOperation> = fc.oneof(
  fc.record({ kind: fc.constant("set" as const), path: generatedPath, value: fc.integer() }),
  fc.record({ kind: fc.constant("delete" as const), path: generatedPath }),
  fc.record({ kind: fc.constant("deletePrefix" as const), prefix: generatedPath }),
  fc.record({ kind: fc.constant("visitPrefix" as const), prefix: generatedPath }),
  fc.constant({ kind: "clear" as const }),
);

function serializePath(path: Path): string {
  return JSON.stringify(path);
}

function isPrefix(prefix: Path, path: Path): boolean {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (!Object.is(prefix[i], path[i])) return false;
  }
  return true;
}

describe("PathTrie model equivalence", () => {
  it("matches a reference map across arbitrary set, delete, prefix, and clear operations", () => {
    fc.assert(
      fc.property(fc.array(generatedOperation, { maxLength: 80 }), (operations) => {
        const trie = createPathTrie<number, Segment>();
        const model = new Map<string, { path: Path; value: number }>();

        for (const operation of operations) {
          switch (operation.kind) {
            case "set": {
              trie.set(operation.path, operation.value);
              model.set(serializePath(operation.path), { path: operation.path, value: operation.value });
              break;
            }
            case "delete": {
              const key = serializePath(operation.path);
              const isDeleted = model.delete(key);
              expect(trie.delete(operation.path)).toBe(isDeleted);
              break;
            }
            case "deletePrefix": {
              let expectedRemovedCount = 0;
              for (const [key, entry] of Array.from(model.entries())) {
                if (isPrefix(operation.prefix, entry.path)) {
                  model.delete(key);
                  expectedRemovedCount++;
                }
              }
              expect(trie.deletePrefix(operation.prefix)).toBe(expectedRemovedCount);
              break;
            }
            case "visitPrefix": {
              const actual: number[] = [];
              trie.visitPrefix(operation.prefix, (v) => actual.push(v));
              const expected: number[] = [];
              for (const entry of model.values()) {
                if (isPrefix(operation.prefix, entry.path)) {
                  expected.push(entry.value);
                }
              }
              expect(actual.sort((a, b) => a - b)).toEqual(expected.sort((a, b) => a - b));
              break;
            }
            case "clear": {
              trie.clear();
              model.clear();
              break;
            }
          }

          expect(trie.size()).toBe(model.size);
        }

        // Verify every surviving entry in the model matches get/has.
        for (const { path, value } of model.values()) {
          expect(trie.has(path)).toBe(true);
          expect(trie.get(path)).toBe(value);
        }
      }),
    );
  });
});
