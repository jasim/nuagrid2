import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  childPath,
  createRowId,
  pathDepth,
  pathEdges,
  pathLevelName,
  pathParent,
  rootPath,
  serializePath,
  serializeRowId,
  rowKey,
  rowNamespace,
  rowPath,
  type LevelPath,
  type PathEdge,
} from "./identity";
import { ROW_NAMESPACES } from "./row-kind";

// Guardrails for swapping the internal wire format (e.g. manual string encoding
// or interned objects). Run with `pnpm test:fc`.

type PathSpec = { root: string; edges: PathEdge[] };

const namespaceArb = fc.constantFrom(...ROW_NAMESPACES);

const pathSpec = (
  levelArb: fc.Arbitrary<string>,
  keyArb: fc.Arbitrary<string>,
): fc.Arbitrary<PathSpec> =>
  fc.record({
    root: levelArb,
    edges: fc.array(fc.record({ rowKey: keyArb, levelName: levelArb }), {
      maxLength: 4,
    }),
  });

const buildPath = ({ root, edges }: PathSpec): LevelPath =>
  edges.reduce(
    (path, { rowKey: key, levelName }) => childPath(path, key, levelName),
    rootPath(root),
  );

const samePathSpec = (a: PathSpec, b: PathSpec): boolean =>
  a.root === b.root &&
  a.edges.length === b.edges.length &&
  a.edges.every(
    (edge, i) =>
      edge.rowKey === b.edges[i].rowKey &&
      edge.levelName === b.edges[i].levelName,
  );

// Tiny alphabet of delimiter-like characters so fast-check actually hits
// boundary/escaping collisions instead of generating unrelated long strings.
const hostileChar = fc.constantFrom("a", "/", ":", "|", "\\", "\0", ",", '"');
const hostileLevel = fc.string({ unit: hostileChar, maxLength: 3 });
const hostileKey = fc.string({ unit: hostileChar, minLength: 1, maxLength: 3 });

describe("identity wire-format invariants", () => {
  it("round-trips paths and row ids through every accessor", () => {
    const anyKey = fc.oneof(fc.string({ minLength: 1 }), hostileKey);
    const anyPath = pathSpec(fc.string(), anyKey);

    fc.assert(
      fc.property(anyPath, namespaceArb, anyKey, (spec, namespace, key) => {
        const path = buildPath(spec);

        expect(pathDepth(path)).toBe(spec.edges.length);
        expect(pathEdges(path)).toEqual(spec.edges);
        expect(pathLevelName(path)).toBe(
          spec.edges.at(-1)?.levelName ?? spec.root,
        );

        // Unwind pathParent all the way back to the root.
        let current = path;
        for (let i = spec.edges.length - 1; i >= 0; i--) {
          const popped = pathParent(current);
          expect(popped).not.toBeNull();
          expect(popped!.parentRowKey).toBe(spec.edges[i].rowKey);
          expect(popped!.childLevelName).toBe(spec.edges[i].levelName);
          current = popped!.parent;
        }
        expect(pathParent(current)).toBeNull();
        expect(serializePath(current)).toBe(serializePath(rootPath(spec.root)));

        // RowId round-trip.
        const id = createRowId(path, namespace, key);
        expect(serializePath(rowPath(id))).toBe(serializePath(path));
        expect(rowNamespace(id)).toBe(namespace);
        expect(rowKey(id)).toBe(key);
      }),
    );
  });

  it("produces deterministic, collision-free keys on delimiter-heavy inputs", () => {
    const hostilePath = pathSpec(hostileLevel, hostileKey);

    fc.assert(
      fc.property(
        hostilePath,
        hostilePath,
        namespaceArb,
        namespaceArb,
        hostileKey,
        hostileKey,
        (specA, specB, nsA, nsB, keyA, keyB) => {
          const pathA = buildPath(specA);
          const pathB = buildPath(specB);

          // Determinism: building the same identity twice yields the same key.
          expect(serializePath(buildPath(specA))).toBe(serializePath(pathA));
          const idA = createRowId(pathA, nsA, keyA);
          expect(serializeRowId(createRowId(buildPath(specA), nsA, keyA))).toBe(
            serializeRowId(idA),
          );

          // No collisions: distinct identities must yield distinct keys.
          const samePath = samePathSpec(specA, specB);
          if (!samePath) {
            expect(serializePath(pathA)).not.toBe(serializePath(pathB));
          }
          if (!(samePath && nsA === nsB && keyA === keyB)) {
            const idB = createRowId(pathB, nsB, keyB);
            expect(serializeRowId(idA)).not.toBe(serializeRowId(idB));
          }
        },
      ),
    );
  });
});
