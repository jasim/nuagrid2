import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { covers } from "../../../testing/covers";
import { LevelPath, RowId, type ColId, type LevelId } from "../../core/shared";
import { Invalidation, topicSets, type Topic, type TopicSet } from "../../selectors";
import { createSnapshotStore, shallowEqual } from "./snapshot-store";

const root = LevelPath.root("orders");
const LEVELS: readonly LevelId[] = [0, 1];
const ROWS: readonly RowId[] = [
  RowId.createEntityRowId(root, "r1"),
  RowId.createEntityRowId(root, "r2"),
];
const COLS: readonly ColId[] = ["c1", "c2"];

const ALL_TOPICS: readonly Topic<{ v: number }>[] = [
  { kind: "grid" },
  { kind: "openLevels" },
  { kind: "cursor" },
  ...LEVELS.flatMap((levelId): Topic<{ v: number }>[] => [
    { kind: "level", levelId },
    { kind: "rowSequence", levelId },
    { kind: "listedRows", levelId },
    ...ROWS.flatMap((rowId): Topic<{ v: number }>[] => [
      { kind: "row", levelId, rowId },
      { kind: "rowValues", levelId, rowId },
      ...COLS.map((colId): Topic<{ v: number }> => ({ kind: "cell", levelId, rowId, colId })),
    ]),
  ]),
];

const ALL_TOPIC_SETS: readonly TopicSet[] = LEVELS.flatMap((levelId) => [
  topicSets.allOfLevel(levelId),
  ...ROWS.map((rowId) => topicSets.cellsOfRow(levelId, rowId)),
]);

function topicId(topic: Topic<unknown>): string {
  return JSON.stringify(topic);
}

// Independent statement of which topics an entry of an invalidation covers. It
// deliberately does not use `topicPath`, so a wrong path in production code
// fails the property below: the tests' `covers` must agree with it, and the
// store is judged by that `covers`, so the store and the rule cannot drift.
function entryCoversTopic(
  entry: Topic | TopicSet,
  topic: Topic<unknown>,
): boolean {
  switch (entry.kind) {
    case "grid":
      return topic.kind === "grid";
    case "openLevels":
      return topic.kind === "openLevels";
    case "cursor":
      return topic.kind === "cursor";
    case "allOfLevel":
      return "levelId" in topic && topic.levelId === entry.levelId;
    case "level":
      return topic.kind === "level" && topic.levelId === entry.levelId;
    case "rowSequence":
      return topic.kind === "rowSequence" && topic.levelId === entry.levelId;
    case "listedRows":
      return topic.kind === "listedRows" && topic.levelId === entry.levelId;
    case "row":
      return (
        topic.kind === "row" &&
        topic.levelId === entry.levelId &&
        topic.rowId === entry.rowId
      );
    case "rowValues":
      return (
        topic.kind === "rowValues" &&
        topic.levelId === entry.levelId &&
        topic.rowId === entry.rowId
      );
    case "cellsOfRow":
      return (
        topic.kind === "cell" &&
        topic.levelId === entry.levelId &&
        topic.rowId === entry.rowId
      );
    case "cell":
      return (
        topic.kind === "cell" &&
        topic.levelId === entry.levelId &&
        topic.rowId === entry.rowId &&
        topic.colId === entry.colId
      );
  }
}

function coveredByAny(scopes: readonly (Topic | TopicSet)[], topic: Topic<unknown>): boolean {
  return scopes.some((entry) => entryCoversTopic(entry, topic));
}

const scopesArb: fc.Arbitrary<(Topic | TopicSet)[]> = fc.array(
  fc.constantFrom<Topic | TopicSet>(...ALL_TOPICS, ...ALL_TOPIC_SETS),
  { maxLength: 8 },
);

describe("SnapshotStore completeness and isolation properties", () => {
  it("wakes every changed covered topic once, never wakes unchanged ones, and never selects uncovered topics", () => {
    fc.assert(
      fc.property(
        fc.subarray([...ALL_TOPICS], { minLength: 1 }),
        scopesArb,
        fc.array(fc.boolean(), {
          minLength: ALL_TOPICS.length,
          maxLength: ALL_TOPICS.length,
        }),
        (subscribed, scopes, shouldMutate) => {
          const invalidation = Invalidation.of(scopes);
          for (const topic of ALL_TOPICS) expect(covers(invalidation, topic)).toBe(coveredByAny(scopes, topic));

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
