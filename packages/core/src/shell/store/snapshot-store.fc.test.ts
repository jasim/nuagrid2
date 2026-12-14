import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeEntityRowId, rootPath, type ColId, type RowId } from "../../core/shared";
import {
  Invalidation,
  pathOfScope,
  scopeCoversTopic,
  scopes,
  type LevelId,
  type Topic,
  type TopicScope,
} from "../../projections";
import { createSnapshotStore, shallowEqual } from "./snapshot-store";

const root = rootPath("orders");
const LEVELS: readonly LevelId[] = [0, 1];
const ROWS: readonly RowId[] = [
  makeEntityRowId(root, "r1"),
  makeEntityRowId(root, "r2"),
];
const COLS: readonly ColId[] = ["c1", "c2"];

const ALL_TOPICS: readonly Topic<{ v: number }>[] = [
  { t: "grid" },
  { t: "levels" },
  { t: "cursor" },
  ...LEVELS.flatMap((level): Topic<{ v: number }>[] => [
    { t: "level", level },
    { t: "sequence", level },
    { t: "rows", level },
    { t: "selection", level },
    ...ROWS.flatMap((row): Topic<{ v: number }>[] => [
      { t: "row", level, row },
      { t: "rowData", level, row },
      ...COLS.map((col): Topic<{ v: number }> => ({ t: "cell", level, row, col })),
    ]),
  ]),
];

const ALL_SCOPES: readonly TopicScope[] = [
  ...ALL_TOPICS,
  ...LEVELS.flatMap((level): TopicScope[] => [
    scopes.levelAll(level),
    scopes.everyRow(level),
    scopes.everyCell(level),
    ...ROWS.map((row) => scopes.rowCells(level, row)),
  ]),
];

function topicId(topic: Topic<unknown>): string {
  return JSON.stringify(pathOfScope(topic));
}

function isPrefixOf(
  prefix: readonly unknown[],
  path: readonly unknown[],
): boolean {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (!Object.is(prefix[i], path[i])) return false;
  }
  return true;
}

const invalidationArb: fc.Arbitrary<Invalidation> = fc
  .array(fc.constantFrom(...ALL_SCOPES), { maxLength: 8 })
  .map((items) => Invalidation.of(...items));

describe("TopicScope path/coverage coherence", () => {
  it("pathOfScope(scope) is a prefix of pathOfScope(topic) iff scopeCoversTopic(scope, topic)", () => {
    for (const scope of ALL_SCOPES) {
      const scopePath = pathOfScope(scope);
      for (const topic of ALL_TOPICS) {
        expect(isPrefixOf(scopePath, pathOfScope(topic))).toBe(
          scopeCoversTopic(scope, topic),
        );
      }
    }
  });
});

describe("SnapshotStore completeness and scope-isolation properties", () => {
  it("wakes every changed covered topic once, never wakes unchanged ones, and never projects uncovered topics", () => {
    fc.assert(
      fc.property(
        fc.subarray([...ALL_TOPICS], { minLength: 1 }),
        invalidationArb,
        fc.array(fc.boolean(), {
          minLength: ALL_TOPICS.length,
          maxLength: ALL_TOPICS.length,
        }),
        (subscribed, invalidation, shouldMutate) => {
          const initialValues = new Map<string, number>();
          const nextValues = new Map<string, number>();

          ALL_TOPICS.forEach((topic, index) => {
            const id = topicId(topic);
            initialValues.set(id, index);
            // Precondition: only topics covered by `invalidation` may change.
            const changed =
              Invalidation.covers(invalidation, topic) && shouldMutate[index];
            nextValues.set(id, changed ? index + 1000 : index);
          });

          const projectedDuringNotify = new Set<string>();
          let tracking = false;

          const store = createSnapshotStore<Map<string, number>>({
            project: (state, topic) => {
              const id = topicId(topic);
              if (tracking) projectedDuringNotify.add(id);
              // Fresh object per projection to verify shallow-equal reference stability.
              return { v: state.get(id)! } as never;
            },
          });

          const wakeCounts = new Map<string, number>();
          const initialSnapshots = new Map<string, { v: number }>();

          for (const topic of subscribed) {
            const id = topicId(topic);
            wakeCounts.set(id, 0);
            initialSnapshots.set(id, store.getSnapshot(initialValues, topic));
            store.subscribe(initialValues, topic, () => {
              wakeCounts.set(id, (wakeCounts.get(id) ?? 0) + 1);
            });
          }

          tracking = true;
          store.notify(nextValues, invalidation);
          tracking = false;

          for (const topic of subscribed) {
            const id = topicId(topic);
            const covered = Invalidation.covers(invalidation, topic);
            const before = initialSnapshots.get(id)!;
            const after = store.getSnapshot(nextValues, topic);
            const expectedChanged = !shallowEqual(
              { v: initialValues.get(id)! },
              { v: nextValues.get(id)! },
            );

            if (!covered) {
              // Uncovered topics must never be projected or woken.
              expect(projectedDuringNotify.has(id)).toBe(false);
              expect(wakeCounts.get(id)).toBe(0);
              expect(after).toBe(before);
            } else if (expectedChanged) {
              expect(wakeCounts.get(id)).toBe(1);
              expect(after).toEqual({ v: nextValues.get(id)! });
              expect(after).not.toBe(before);
            } else {
              expect(wakeCounts.get(id)).toBe(0);
              expect(after).toBe(before);
            }
          }
        },
      ),
    );
  });
});
