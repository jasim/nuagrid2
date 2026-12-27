import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PersistentMap } from "./persistent-map";

type Key = string | number;

// Few enough keys that they are often set again and deleted. Some share a whole
// hash (1, 1.5 and 1 + 2 ** 32; "Aa" and "BB"), and some share only its low bits.
const key: fc.Arbitrary<Key> = fc.oneof(
  fc.constantFrom<Key>(1, 1.5, 1 + 2 ** 32, "Aa", "BB", "AaAa", "BBBB", "AaBB", ""),
  fc.integer({ min: -2, max: 70 }),
  fc.integer({ min: 0, max: 5 }).map((n) => 1 + n * 2 ** 10),
);
const edit = fc.oneof(
  { weight: 3, arbitrary: fc.record({ key, value: fc.integer({ min: 0, max: 3 }) }) },
  { weight: 2, arbitrary: fc.record({ key }) },
);
const edits = fc.array(edit, { maxLength: 80 });

function entriesOf(map: PersistentMap<Key, number>): Map<Key, number> {
  const entries = new Map<Key, number>();
  map.forEach((value, each) => entries.set(each, value));
  return entries;
}

describe("PersistentMap", () => {
  it("agrees with a Map after any edits, and no edit changes an earlier version", () => {
    fc.assert(
      fc.property(edits, fc.array(key), (steps, lookups) => {
        const model = new Map<Key, number>();
        let map = PersistentMap.empty<Key, number>();
        const versions = [{ map, entries: new Map(model) }];
        for (const step of steps) {
          if ("value" in step) {
            model.set(step.key, step.value);
            map = map.set(step.key, step.value);
          } else {
            model.delete(step.key);
            map = map.delete(step.key);
          }
          versions.push({ map, entries: new Map(model) });
        }
        for (const version of versions) {
          expect(entriesOf(version.map)).toEqual(version.entries);
          expect(version.map.size).toBe(version.entries.size);
          for (const each of lookups) {
            expect(version.map.get(each)).toBe(version.entries.get(each));
            expect(version.map.has(each)).toBe(version.entries.has(each));
          }
        }
      }),
    );
  });

  it("answers `some` as its entries do, and looks at no entry after the first that is so", () => {
    fc.assert(
      fc.property(edits, fc.integer({ min: 0, max: 4 }), (steps, sought) => {
        const map = steps.reduce(
          (each, step) => ("value" in step ? each.set(step.key, step.value) : each.delete(step.key)),
          PersistentMap.empty<Key, number>(),
        );
        const answers: boolean[] = [];
        const isFound = map.some((value) => {
          answers.push(value === sought);
          return value === sought;
        });
        expect(isFound).toBe([...entriesOf(map).values()].includes(sought));
        expect(answers.slice(0, -1)).not.toContain(true);
      }),
    );
  });

  it("diffs two versions into the entries whose key only one of them has", () => {
    const foldEdits = (map: PersistentMap<Key, number>, steps: readonly { key: Key; value?: number }[]) =>
      steps.reduce(
        (each, step) => (step.value === undefined ? each.delete(step.key) : each.set(step.key, step.value)),
        map,
      );
    fc.assert(
      fc.property(edits, edits, fc.boolean(), (first, then, areRelated) => {
        const before = foldEdits(PersistentMap.empty(), first);
        const after = foldEdits(areRelated ? before : PersistentMap.empty(), then);
        const { added, removed } = after.diff(before);
        const entriesBefore = entriesOf(before);
        const entriesAfter = entriesOf(after);
        expect(new Map(added)).toEqual(new Map([...entriesAfter].filter(([each]) => !entriesBefore.has(each))));
        expect(new Map(removed)).toEqual(new Map([...entriesBefore].filter(([each]) => !entriesAfter.has(each))));
        expect(added.length + removed.length).toBe(new Map([...added, ...removed]).size);
      }),
    );
  });
});
