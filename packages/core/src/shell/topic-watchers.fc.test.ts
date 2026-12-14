import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeEntityRowId, rootPath, type ColId, type RowId } from "../core/shared";
import {
  type InvalidatedTopics,
  type LevelId,
  type LevelTopicChanges,
  type RowTopicChanges,
  type Topic,
} from "../projections";
import {
  createTopicWatchers,
  pathOfTopic,
  shallowEqual,
} from "./topic-watchers";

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

function topicId(topic: Topic<unknown>): string {
  return JSON.stringify(pathOfTopic(topic));
}

function isCoveredBy(
  topic: Topic<unknown>,
  invalidated: InvalidatedTopics,
): boolean {
  switch (topic.t) {
    case "grid":
      return invalidated.grid;
    case "levels":
      return invalidated.levels;
    case "cursor":
      return invalidated.cursor;
    default: {
      const level = invalidated.byLevel.get(topic.level);
      if (!level) return false;
      if (level.all) return true;
      switch (topic.t) {
        case "level":
          return level.level;
        case "sequence":
          return level.sequence;
        case "rows":
          return level.rows;
        case "selection":
          return level.selection;
        case "row":
          return level.everyRow || (level.byRow.get(topic.row)?.row ?? false);
        case "rowData":
          return level.byRow.get(topic.row)?.rowData ?? false;
        case "cell": {
          if (level.everyCell) return true;
          const row = level.byRow.get(topic.row);
          if (!row) return false;
          return row.cells === "all" || row.cells.has(topic.col);
        }
      }
    }
  }
}

const rowChangesArb: fc.Arbitrary<RowTopicChanges> = fc.record({
  row: fc.boolean(),
  rowData: fc.boolean(),
  cells: fc.oneof(
    fc.constant("all" as const),
    fc.subarray([...COLS]).map((cols) => new Set(cols)),
  ),
});

const levelChangesArb: fc.Arbitrary<LevelTopicChanges> = fc.record({
  all: fc.boolean(),
  level: fc.boolean(),
  sequence: fc.boolean(),
  rows: fc.boolean(),
  selection: fc.boolean(),
  everyRow: fc.boolean(),
  everyCell: fc.boolean(),
  byRow: fc
    .subarray([...ROWS])
    .chain((rows) =>
      fc
        .tuple(...rows.map((r) => rowChangesArb.map((c) => [r, c] as const)))
        .map((entries) => new Map<RowId, RowTopicChanges>(entries)),
    ),
});

const invalidatedArb: fc.Arbitrary<InvalidatedTopics> = fc.record({
  grid: fc.boolean(),
  levels: fc.boolean(),
  cursor: fc.boolean(),
  byLevel: fc
    .subarray([...LEVELS])
    .chain((levels) =>
      fc
        .tuple(...levels.map((l) => levelChangesArb.map((c) => [l, c] as const)))
        .map((entries) => new Map<LevelId, LevelTopicChanges>(entries)),
    ),
});

describe("TopicWatchers completeness and scope-isolation properties", () => {
  it("wakes every changed covered topic once, never wakes unchanged ones, and never projects uncovered topics", () => {
    fc.assert(
      fc.property(
        fc.subarray([...ALL_TOPICS], { minLength: 1 }),
        invalidatedArb,
        fc.array(fc.boolean(), {
          minLength: ALL_TOPICS.length,
          maxLength: ALL_TOPICS.length,
        }),
        (subscribed, invalidated, shouldMutate) => {
          const initialValues = new Map<string, number>();
          const nextValues = new Map<string, number>();

          ALL_TOPICS.forEach((topic, index) => {
            const id = topicId(topic);
            initialValues.set(id, index);
            // Precondition: only topics covered by `invalidated` may change.
            const changed = isCoveredBy(topic, invalidated) && shouldMutate[index];
            nextValues.set(id, changed ? index + 1000 : index);
          });

          const projectedDuringNotify = new Set<string>();
          let tracking = false;

          const watchers = createTopicWatchers<Map<string, number>>({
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
            initialSnapshots.set(id, watchers.getSnapshot(initialValues, topic));
            watchers.subscribe(initialValues, topic, () => {
              wakeCounts.set(id, (wakeCounts.get(id) ?? 0) + 1);
            });
          }

          tracking = true;
          watchers.notify(nextValues, invalidated);
          tracking = false;

          for (const topic of subscribed) {
            const id = topicId(topic);
            const covered = isCoveredBy(topic, invalidated);
            const before = initialSnapshots.get(id)!;
            const after = watchers.getSnapshot(nextValues, topic);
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
