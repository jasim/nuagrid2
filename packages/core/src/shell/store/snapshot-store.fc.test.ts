import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createEntityRowId, rootPath, type ColId, type LevelId, type RowId } from "../../core/shared";
import {
  Invalidation,
  scopes,
  type Topic,
  type TopicScope,
} from "../../selectors";
import { createSnapshotStore, shallowEqual } from "./snapshot-store";

const root = rootPath("orders");
const LEVELS: readonly LevelId[] = [0, 1];
const ROWS: readonly RowId[] = [
  createEntityRowId(root, "r1"),
  createEntityRowId(root, "r2"),
];
const COLS: readonly ColId[] = ["c1", "c2"];

const ALL_TOPICS: readonly Topic<{ v: number }>[] = [
  { kind: "grid" },
  { kind: "levels" },
  { kind: "cursor" },
  ...LEVELS.flatMap((levelId): Topic<{ v: number }>[] => [
    { kind: "level", levelId },
    { kind: "sequence", levelId },
    { kind: "rows", levelId },
    ...ROWS.flatMap((rowId): Topic<{ v: number }>[] => [
      { kind: "row", levelId, rowId },
      { kind: "rowValues", levelId, rowId },
      ...COLS.map((colId): Topic<{ v: number }> => ({ kind: "cell", levelId, rowId, colId })),
    ]),
  ]),
];

const ALL_SCOPES: readonly TopicScope[] = [
  ...ALL_TOPICS,
  ...LEVELS.flatMap((levelId): TopicScope[] => [
    scopes.levelAll(levelId),
    scopes.everyRow(levelId),
    scopes.everyCell(levelId),
    ...ROWS.map((rowId) => scopes.rowCells(levelId, rowId)),
  ]),
];

function topicId(topic: Topic<unknown>): string {
  return JSON.stringify(topic);
}

// Independent statement of which topics a scope covers. It deliberately does not
// use `pathOfScope`, so a wrong path in production code fails the property below.
function scopeCoversTopic(
  scope: TopicScope,
  topic: Topic<unknown>,
): boolean {
  switch (scope.kind) {
    case "grid":
      return topic.kind === "grid";
    case "levels":
      return topic.kind === "levels";
    case "cursor":
      return topic.kind === "cursor";
    case "levelAll":
      return "levelId" in topic && topic.levelId === scope.levelId;
    case "level":
      return topic.kind === "level" && topic.levelId === scope.levelId;
    case "sequence":
      return topic.kind === "sequence" && topic.levelId === scope.levelId;
    case "rows":
      return topic.kind === "rows" && topic.levelId === scope.levelId;
    case "everyRow":
      return topic.kind === "row" && topic.levelId === scope.levelId;
    case "row":
      return (
        topic.kind === "row" &&
        topic.levelId === scope.levelId &&
        topic.rowId === scope.rowId
      );
    case "rowValues":
      return (
        topic.kind === "rowValues" &&
        topic.levelId === scope.levelId &&
        topic.rowId === scope.rowId
      );
    case "everyCell":
      return topic.kind === "cell" && topic.levelId === scope.levelId;
    case "rowCells":
      return (
        topic.kind === "cell" &&
        topic.levelId === scope.levelId &&
        topic.rowId === scope.rowId
      );
    case "cell":
      return (
        topic.kind === "cell" &&
        topic.levelId === scope.levelId &&
        topic.rowId === scope.rowId &&
        topic.colId === scope.colId
      );
  }
}

function covers(invalidation: Invalidation, topic: Topic<unknown>): boolean {
  return invalidation.scopes.some((scope) => scopeCoversTopic(scope, topic));
}

const invalidationArb: fc.Arbitrary<Invalidation> = fc
  .array(fc.constantFrom(...ALL_SCOPES), { maxLength: 8 })
  .map((items) => Invalidation.of(...items));

describe("SnapshotStore completeness and scope-isolation properties", () => {
  it("wakes every changed covered topic once, never wakes unchanged ones, and never selects uncovered topics", () => {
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
            const changed = covers(invalidation, topic) && shouldMutate[index];
            nextValues.set(id, changed ? index + 1000 : index);
          });

          const selectedDuringNotify = new Set<string>();
          let tracking = false;

          const store = createSnapshotStore<Map<string, number>>({
            select: (state, topic) => {
              const id = topicId(topic);
              if (tracking) selectedDuringNotify.add(id);
              // Fresh object per selection to verify shallow-equal reference stability.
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
            const covered = covers(invalidation, topic);
            const before = initialSnapshots.get(id)!;
            const after = store.getSnapshot(nextValues, topic);
            const expectedChanged = !shallowEqual(
              { v: initialValues.get(id)! },
              { v: nextValues.get(id)! },
            );

            if (!covered) {
              // Uncovered topics must never be selected or woken.
              expect(selectedDuringNotify.has(id)).toBe(false);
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
