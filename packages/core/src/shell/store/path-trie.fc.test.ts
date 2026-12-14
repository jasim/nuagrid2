import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createPathTrie } from "./path-trie";

type Segment = string | number;
type Path = readonly Segment[];

type Op =
  | { kind: "set"; path: Path; value: number }
  | { kind: "delete"; path: Path }
  | { kind: "deletePrefix"; prefix: Path }
  | { kind: "visitPrefix"; prefix: Path }
  | { kind: "clear" };

const segmentArb: fc.Arbitrary<Segment> = fc.oneof(
  fc.constantFrom("grid", "level", "row", "cell", "r1", "r2", "c1", "c2"),
  fc.constantFrom(0, 1, 2),
);

const pathArb: fc.Arbitrary<Path> = fc.array(segmentArb, { maxLength: 4 });

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("set" as const), path: pathArb, value: fc.integer() }),
  fc.record({ kind: fc.constant("delete" as const), path: pathArb }),
  fc.record({ kind: fc.constant("deletePrefix" as const), prefix: pathArb }),
  fc.record({ kind: fc.constant("visitPrefix" as const), prefix: pathArb }),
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
      fc.property(fc.array(opArb, { maxLength: 80 }), (ops) => {
        const trie = createPathTrie<number, Segment>();
        const model = new Map<string, { path: Path; value: number }>();

        for (const op of ops) {
          switch (op.kind) {
            case "set": {
              trie.set(op.path, op.value);
              model.set(serializePath(op.path), { path: op.path, value: op.value });
              break;
            }
            case "delete": {
              const key = serializePath(op.path);
              const expected = model.delete(key);
              expect(trie.delete(op.path)).toBe(expected);
              break;
            }
            case "deletePrefix": {
              let expectedRemoved = 0;
              for (const [key, entry] of Array.from(model.entries())) {
                if (isPrefix(op.prefix, entry.path)) {
                  model.delete(key);
                  expectedRemoved++;
                }
              }
              expect(trie.deletePrefix(op.prefix)).toBe(expectedRemoved);
              break;
            }
            case "visitPrefix": {
              const actual: number[] = [];
              trie.visitPrefix(op.prefix, (v) => actual.push(v));
              const expected: number[] = [];
              for (const entry of model.values()) {
                if (isPrefix(op.prefix, entry.path)) {
                  expected.push(entry.value);
                }
              }
              expect(actual.sort((a, b) => a - b)).toEqual(
                expected.sort((a, b) => a - b),
              );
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
