import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isTopicCovered } from "../../../testing/covers";
import { LevelPath, RowId, type ColId } from "../../core/shared";
import { Invalidation, topicSets, type Topic, type TopicSet } from "../../selectors";
import { createSnapshotStore, shallowEquals } from "./snapshot-store";

const root = LevelPath.root("orders");
const LEVELS: readonly LevelPath[] = [root, LevelPath.child(root, "r1", "lines")];
// The level each row is on, as the test made it: the model below reads this,
// never the path inside the row's id.
const LEVEL_OF_ROW = new Map<RowId, LevelPath>(
  LEVELS.flatMap((path) => ["r1", "r2"].map((key): [RowId, LevelPath] => [RowId.createForEntity(path, key), path])),
);
const ROWS: readonly RowId[] = [...LEVEL_OF_ROW.keys()];
const COLS: readonly ColId[] = ["c1", "c2"];

const ALL_TOPICS: readonly Topic<{ v: number }>[] = [
  { kind: "grid" },
  { kind: "openLevels" },
  { kind: "cursor" },
  { kind: "failedWrites" },
  { kind: "cellRange" },
  { kind: "selectedRows" },
  { kind: "selectedRowCount", path: null },
  ...LEVELS.flatMap((path): Topic<{ v: number }>[] => [
    { kind: "level", path },
    { kind: "rowSequence", path },
    { kind: "listedRows", path },
    { kind: "selectedRowCount", path },
  ]),
  ...ROWS.flatMap((rowId): Topic<{ v: number }>[] => [
    { kind: "row", rowId },
    { kind: "rowValues", rowId },
    ...COLS.map((colId): Topic<{ v: number }> => ({ kind: "cell", rowId, colId })),
  ]),
];

const ALL_TOPIC_SETS: readonly TopicSet[] = [
  topicSets.allLevels(),
  ...LEVELS.flatMap((path) => [topicSets.allOfLevel(path), topicSets.cellsOfLevel(path)]),
  ...ROWS.map((rowId) => topicSets.cellsOfRow(rowId)),
];

function serializeTopic(topic: Topic<unknown>): string {
  return JSON.stringify(topic);
}

/** The level a topic is about, or undefined for one about the whole grid. */
function levelOfTopic(topic: Topic<unknown>): LevelPath | undefined {
  if ("path" in topic) return topic.path ?? undefined;
  if ("rowId" in topic) return LEVEL_OF_ROW.get(topic.rowId);
  return undefined;
}

// Independent statement of which topics an entry of an invalidation covers. It
// deliberately does not use `topicPathOf`, so a wrong path in production code
// fails the property below: the tests' `isTopicCovered` must agree with it, and the
// store is judged by that `isTopicCovered`, so the store and the rule cannot drift.
function entryCoversTopic(entry: Topic | TopicSet, topic: Topic<unknown>): boolean {
  switch (entry.kind) {
    case "grid":
      return topic.kind === "grid";
    case "openLevels":
      return topic.kind === "openLevels";
    case "cursor":
      return topic.kind === "cursor";
    case "failedWrites":
      return topic.kind === "failedWrites";
    case "cellRange":
      return topic.kind === "cellRange";
    case "selectedRows":
      return topic.kind === "selectedRows";
    case "selectedRowCount":
      return topic.kind === "selectedRowCount" && topic.path === entry.path;
    case "allLevels":
      return levelOfTopic(topic) !== undefined;
    case "allOfLevel":
      return levelOfTopic(topic) === entry.path;
    case "level":
      return topic.kind === "level" && topic.path === entry.path;
    case "rowSequence":
      return topic.kind === "rowSequence" && topic.path === entry.path;
    case "listedRows":
      return topic.kind === "listedRows" && topic.path === entry.path;
    case "row":
      return topic.kind === "row" && topic.rowId === entry.rowId;
    case "rowValues":
      return topic.kind === "rowValues" && topic.rowId === entry.rowId;
    case "cellsOfLevel":
      return topic.kind === "cell" && LEVEL_OF_ROW.get(topic.rowId) === entry.path;
    case "cellsOfRow":
      return topic.kind === "cell" && topic.rowId === entry.rowId;
    case "cell":
      return topic.kind === "cell" && topic.rowId === entry.rowId && topic.colId === entry.colId;
  }
}

function isCoveredByAny(scopes: readonly (Topic | TopicSet)[], topic: Topic<unknown>): boolean {
  return scopes.some((entry) => entryCoversTopic(entry, topic));
}

const generatedScopes: fc.Arbitrary<(Topic | TopicSet)[]> = fc.array(
  fc.constantFrom<Topic | TopicSet>(...ALL_TOPICS, ...ALL_TOPIC_SETS),
  { maxLength: 8 },
);

describe("SnapshotStore completeness and isolation properties", () => {
  it("wakes every changed covered topic once, never wakes unchanged ones, and never selects uncovered topics", () => {
    fc.assert(
      fc.property(
        fc.subarray([...ALL_TOPICS], { minLength: 1 }),
        generatedScopes,
        fc.array(fc.boolean(), {
          minLength: ALL_TOPICS.length,
          maxLength: ALL_TOPICS.length,
        }),
        (subscribed, scopes, shouldMutate) => {
          const invalidation = Invalidation.create(scopes);
          for (const topic of ALL_TOPICS)
            expect(isTopicCovered(invalidation, topic)).toBe(isCoveredByAny(scopes, topic));

          const initialValues = new Map<string, number>();
          const nextValues = new Map<string, number>();

          ALL_TOPICS.forEach((topic, index) => {
            const id = serializeTopic(topic);
            initialValues.set(id, index);
            // Precondition: only topics covered by `invalidation` may change.
            const isChanged = isTopicCovered(invalidation, topic) && shouldMutate[index];
            nextValues.set(id, isChanged ? index + 1000 : index);
          });

          const selectedDuringNotify = new Set<string>();
          let isTracking = false;

          const store = createSnapshotStore<Map<string, number>>({
            select: (state, topic) => {
              const id = serializeTopic(topic);
              if (isTracking) selectedDuringNotify.add(id);
              // Fresh object per selection to verify shallow-equal reference stability.
              return { v: state.get(id)! } as never;
            },
          });

          const wakeCounts = new Map<string, number>();
          const initialSnapshots = new Map<string, { v: number }>();

          for (const topic of subscribed) {
            const id = serializeTopic(topic);
            wakeCounts.set(id, 0);
            initialSnapshots.set(id, store.getSnapshot(initialValues, topic));
            store.subscribe(initialValues, topic, () => {
              wakeCounts.set(id, (wakeCounts.get(id) ?? 0) + 1);
            });
          }

          isTracking = true;
          store.notify(nextValues, invalidation);
          isTracking = false;

          for (const topic of subscribed) {
            const id = serializeTopic(topic);
            const isCovered = isTopicCovered(invalidation, topic);
            const before = initialSnapshots.get(id)!;
            const after = store.getSnapshot(nextValues, topic);
            const isChangeExpected = !shallowEquals({ v: initialValues.get(id)! }, { v: nextValues.get(id)! });

            if (!isCovered) {
              // Uncovered topics must never be selected or woken.
              expect(selectedDuringNotify.has(id)).toBe(false);
              expect(wakeCounts.get(id)).toBe(0);
              expect(after).toBe(before);
            } else if (isChangeExpected) {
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
