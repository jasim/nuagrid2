import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LevelPath, RowId, type PathEdge } from "./index";
import { ROW_NAMESPACES } from "./row-kind";

// Guardrails for swapping the internal wire format (e.g. manual string encoding
// or interned objects). Run with `pnpm test:fc`.

type PathParts = { root: string; edges: PathEdge[] };

const generatedNamespace = fc.constantFrom(...ROW_NAMESPACES);

const generatedPathParts = (
  generatedLevelName: fc.Arbitrary<string>,
  generatedRowKey: fc.Arbitrary<string>,
): fc.Arbitrary<PathParts> =>
  fc.record({
    root: generatedLevelName,
    edges: fc.array(fc.record({ rowKey: generatedRowKey, levelName: generatedLevelName }), {
      maxLength: 4,
    }),
  });

const createLevelPath = ({ root, edges }: PathParts): LevelPath =>
  edges.reduce((path, { rowKey: key, levelName }) => LevelPath.child(path, key, levelName), LevelPath.root(root));

const pathPartsEquals = (a: PathParts, b: PathParts): boolean =>
  a.root === b.root &&
  a.edges.length === b.edges.length &&
  a.edges.every((edge, i) => edge.rowKey === b.edges[i].rowKey && edge.levelName === b.edges[i].levelName);

// Tiny alphabet of delimiter-like characters so fast-check actually hits
// boundary/escaping collisions instead of generating unrelated long strings.
// It holds the unit separator a row id divides its parts with, a lone
// surrogate, and characters HTML or CSS rewrite.
const hostileCharacter = fc.constantFrom("a", "/", ":", "|", "\\", "\0", ",", '"', "\u001f", "\ud800", "\r");
const hostileLevel = fc.string({ unit: hostileCharacter, maxLength: 3 });
const hostileKey = fc.string({ unit: hostileCharacter, minLength: 1, maxLength: 3 });

describe("identity wire-format invariants", () => {
  it("round-trips paths and row ids through every accessor", () => {
    const anyKey = fc.oneof(fc.string({ minLength: 1 }), hostileKey);
    const anyPath = generatedPathParts(fc.oneof(fc.string(), hostileLevel), anyKey);

    fc.assert(
      fc.property(anyPath, generatedNamespace, anyKey, (spec, namespace, key) => {
        const path = createLevelPath(spec);

        expect(LevelPath.depth(path)).toBe(spec.edges.length);
        expect(LevelPath.edges(path)).toEqual(spec.edges);
        expect(LevelPath.levelName(path)).toBe(spec.edges.at(-1)?.levelName ?? spec.root);

        // Unwind LevelPath.parent all the way back to the root.
        let current = path;
        for (let i = spec.edges.length - 1; i >= 0; i--) {
          const popped = LevelPath.parent(current);
          expect(popped).not.toBeNull();
          expect(popped!.parentRowKey).toBe(spec.edges[i].rowKey);
          expect(popped!.childLevelName).toBe(spec.edges[i].levelName);
          current = popped!.parentPath;
        }
        expect(LevelPath.parent(current)).toBeNull();
        expect(LevelPath.serialize(current)).toBe(LevelPath.serialize(LevelPath.root(spec.root)));

        // RowId round-trip.
        expect(RowId.rowKey(RowId.create(path, namespace, key))).toBe(key);
      }),
    );
  });

  it("produces deterministic, collision-free keys on delimiter-heavy inputs", () => {
    const hostilePath = generatedPathParts(hostileLevel, hostileKey);

    fc.assert(
      fc.property(
        hostilePath,
        hostilePath,
        generatedNamespace,
        generatedNamespace,
        hostileKey,
        hostileKey,
        (partsA, partsB, namespaceA, namespaceB, keyA, keyB) => {
          const pathA = createLevelPath(partsA);
          const pathB = createLevelPath(partsB);

          // Determinism: building the same identity twice yields the same key.
          expect(LevelPath.serialize(createLevelPath(partsA))).toBe(LevelPath.serialize(pathA));
          const idA = RowId.create(pathA, namespaceA, keyA);
          expect(RowId.serialize(RowId.create(createLevelPath(partsA), namespaceA, keyA))).toBe(RowId.serialize(idA));

          // No collisions: distinct identities must yield distinct keys.
          const isSamePath = pathPartsEquals(partsA, partsB);
          if (!isSamePath) {
            expect(LevelPath.serialize(pathA)).not.toBe(LevelPath.serialize(pathB));
          }
          if (!(isSamePath && namespaceA === namespaceB && keyA === keyB)) {
            const idB = RowId.create(pathB, namespaceB, keyB);
            expect(RowId.serialize(idA)).not.toBe(RowId.serialize(idB));
          }
        },
      ),
    );
  });
});
