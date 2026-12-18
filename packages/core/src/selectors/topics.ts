// Defines what a UI component can watch (`Topic`) and how the core reports
// what may have changed after a state update (`Invalidation`).
//
// Mental model:
//   Command ─▶ transition(state, cmd) ─▶ { state, invalidation, notices, reply }
//                                            │       │
//                                            ▼       ▼
//                                      select(state, topic)
//                                            │
//                                            ▼
//                                   SnapshotStore (cache + shallowEqual + notify)
//
// Why topics are closed and indexed (unlike ad-hoc Redux/Zustand selectors):
// - Ad-hoc selectors (`state => ...`) must re-run for every mounted component
//   on every state change. Here, the set of views is closed and named by
//   `Topic` so the core can say in an `Invalidation` which may have changed, and
//   `SnapshotStore` only re-runs the selectors of those.
//
// - `Topic<V>` names one exact UI slice (the grid, cursor, one level, one row,
//   or one cell). The phantom `_view` field lets TypeScript infer `V` with
//   zero runtime cost.
// - `TopicSet` names many topics at once (all of a level, or the cells of a
//   row), so that a broad change is O(1) to report. A name with "of" in it is a
//   set; any other is one topic.
// - `Invalidation` lists the topics, and sets of them, that may have changed.
// - `topicPath` gives a topic its place in the shell's `SnapshotStore` prefix
//   index. A set holds every topic whose path starts with the set's path.
//
// Subscriptions do not nest. A subscriber to `level` is not notified when a row
// or cell in that level changes. `allOfLevel` does not hold the topics of the
// levels under its rows, which have their own ids.

import type { ColId, LevelId, RowId } from "../core/shared";

export type Topic<V = unknown> = (
  | { readonly kind: "grid" }
  | { readonly kind: "openLevels" }
  | { readonly kind: "cursor" }
  | { readonly kind: "level"; readonly levelId: LevelId }
  | { readonly kind: "rowSequence"; readonly levelId: LevelId }
  | { readonly kind: "listedRows"; readonly levelId: LevelId }
  | { readonly kind: "row"; readonly levelId: LevelId; readonly rowId: RowId }
  | { readonly kind: "rowValues"; readonly levelId: LevelId; readonly rowId: RowId }
  | {
      readonly kind: "cell";
      readonly levelId: LevelId;
      readonly rowId: RowId;
      readonly colId: ColId;
    }
) & { readonly _view?: () => V };

/**
 * Many topics at once, named without listing them. Nothing can be read from a
 * set or subscribed to; it only says what may have changed.
 * - `allOfLevel`: every topic with `levelId`
 * - `cellsOfRow`: every `cell` topic of `(levelId, rowId)`
 */
export type TopicSet =
  | { readonly kind: "allOfLevel"; readonly levelId: LevelId }
  | { readonly kind: "cellsOfRow"; readonly levelId: LevelId; readonly rowId: RowId };

/** Constructors for each `TopicSet`, as `topics` has for each `Topic`. */
export const topicSets = {
  allOfLevel: (levelId: LevelId): TopicSet => ({ kind: "allOfLevel", levelId }),
  cellsOfRow: (levelId: LevelId, rowId: RowId): TopicSet => ({ kind: "cellsOfRow", levelId, rowId }),
};

/** The topics whose views may have changed. They may overlap. */
export type Invalidation = readonly (Topic | TopicSet)[];

/**
 * Where a topic is in the shell's prefix index. The path of a `TopicSet` is a
 * prefix of the path of each topic in it, and of no other;
 * `snapshot-store.fc.test.ts` checks this against an independent statement of
 * the rule. Two topics name the same thing iff their paths are equal part by
 * part, which React's `useTopic` relies on; the tuple type keeps the number of
 * parts to the five it compares.
 */
export function topicPath(topic: Topic | TopicSet): readonly [unknown?, unknown?, unknown?, unknown?, unknown?] {
  switch (topic.kind) {
    case "grid":
      return ["grid"];
    case "openLevels":
      return ["openLevels"];
    case "cursor":
      return ["cursor"];
    case "allOfLevel":
      return ["level", topic.levelId];
    case "level":
      return ["level", topic.levelId, "level"];
    case "rowSequence":
      return ["level", topic.levelId, "rowSequence"];
    case "listedRows":
      return ["level", topic.levelId, "listedRows"];
    case "row":
      return ["level", topic.levelId, "row", topic.rowId];
    case "rowValues":
      return ["level", topic.levelId, "rowValues", topic.rowId];
    case "cellsOfRow":
      return ["level", topic.levelId, "cell", topic.rowId];
    case "cell":
      return ["level", topic.levelId, "cell", topic.rowId, topic.colId];
  }
}
