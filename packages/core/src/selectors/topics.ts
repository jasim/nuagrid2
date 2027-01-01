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
//                                   SnapshotStore (cache + shallowEquals + notify)
//
// Why topics are closed and indexed (unlike ad-hoc Redux/Zustand selectors):
// - Ad-hoc selectors (`state => ...`) must re-run for every mounted component
//   on every state change. Here, the set of views is closed and named by
//   `Topic` so the core can say in an `Invalidation` which may have changed, and
//   `SnapshotStore` only re-runs the selectors of those.
//
// - `Topic<View>` names one exact UI slice (the grid, cursor, one level, one row,
//   or one cell). The phantom `_view` field lets TypeScript infer `View` with
//   zero runtime cost.
// - `TopicSet` names many topics at once (all of a level, or the cells of a
//   row), so that a broad change is O(1) to report. A name with "of" in it is a
//   set; any other is one topic.
// - `Invalidation` (in `invalidation.ts`) holds the topics, and sets of them,
//   that may have changed.
// - `topicPathOf` gives a topic its place in the shell's `SnapshotStore` prefix
//   index. A set holds every topic whose path starts with the set's path.
//
// Subscriptions do not nest. A subscriber to `level` is not notified when a row
// or cell in that level changes. `allOfLevel` does not hold the topics of the
// levels under its rows, which have their own paths.
//
// A level's topics are named by its path, and a row's by its id, which holds
// the path of its level.

import { RowId, type ColId, type LevelPath } from "../core/shared";

// ============================================================================
// Types
// ============================================================================

export type Topic<View = unknown> = (
  | { readonly kind: "grid" }
  | { readonly kind: "openLevels" }
  | { readonly kind: "cursor" }
  | { readonly kind: "failedWrites" }
  | { readonly kind: "cellRange" }
  | { readonly kind: "selectedRows" }
  | { readonly kind: "selectedRowCount"; readonly path: LevelPath | null }
  | { readonly kind: "level"; readonly path: LevelPath }
  | { readonly kind: "rowSequence"; readonly path: LevelPath }
  | { readonly kind: "listedRows"; readonly path: LevelPath }
  | { readonly kind: "row"; readonly rowId: RowId }
  | { readonly kind: "rowValues"; readonly rowId: RowId }
  | { readonly kind: "cell"; readonly rowId: RowId; readonly colId: ColId }
) & { readonly _view?: () => View };

/**
 * Many topics at once, named without listing them. Nothing can be read from a
 * set or subscribed to; it only says what may have changed.
 * - `allLevels`: every topic of every level, and of their rows and cells
 * - `allOfLevel`: every topic of the level at `path`, and of its rows and cells
 * - `cellsOfLevel`: every `cell` topic of the level at `path`
 * - `cellsOfRow`: every `cell` topic of `rowId`
 */
export type TopicSet =
  | { readonly kind: "allLevels" }
  | { readonly kind: "allOfLevel"; readonly path: LevelPath }
  | { readonly kind: "cellsOfLevel"; readonly path: LevelPath }
  | { readonly kind: "cellsOfRow"; readonly rowId: RowId };

// ============================================================================
// Constructors
// ============================================================================

/** Constructors for each `TopicSet`, as `topics` has for each `Topic`. */
export const topicSets = {
  allLevels: (): TopicSet => ({ kind: "allLevels" }),
  allOfLevel: (path: LevelPath): TopicSet => ({ kind: "allOfLevel", path }),
  cellsOfLevel: (path: LevelPath): TopicSet => ({ kind: "cellsOfLevel", path }),
  cellsOfRow: (rowId: RowId): TopicSet => ({ kind: "cellsOfRow", rowId }),
};

// ============================================================================
// Reads
// ============================================================================

/**
 * Where a topic is in the shell's prefix index. The path of a `TopicSet` is a
 * prefix of the path of each topic in it, and of no other, which is the rule
 * the store's prefix walk follows; `snapshot-store.fc.test.ts` checks this against
 * an independent statement of the rule. Two topics name the same thing iff their paths are equal part by
 * part, which React's `useTopic` relies on; the tuple type keeps the number of
 * parts to the five it compares.
 */
export function topicPathOf(scope: Topic | TopicSet): readonly [unknown?, unknown?, unknown?, unknown?, unknown?] {
  switch (scope.kind) {
    case "grid":
      return ["grid"];
    case "openLevels":
      return ["openLevels"];
    case "cursor":
      return ["cursor"];
    case "failedWrites":
      return ["failedWrites"];
    case "cellRange":
      return ["cellRange"];
    case "selectedRows":
      return ["selectedRows"];
    case "selectedRowCount":
      return scope.path === null ? ["selectedRowCount"] : ["level", scope.path, "selectedRowCount"];
    case "allLevels":
      return ["level"];
    case "allOfLevel":
      return ["level", scope.path];
    case "level":
      return ["level", scope.path, "level"];
    case "rowSequence":
      return ["level", scope.path, "rowSequence"];
    case "listedRows":
      return ["level", scope.path, "listedRows"];
    case "row":
      return ["level", RowId.levelPath(scope.rowId), "row", scope.rowId];
    case "rowValues":
      return ["level", RowId.levelPath(scope.rowId), "rowValues", scope.rowId];
    case "cellsOfLevel":
      return ["level", scope.path, "cell"];
    case "cellsOfRow":
      return ["level", RowId.levelPath(scope.rowId), "cell", scope.rowId];
    case "cell":
      return ["level", RowId.levelPath(scope.rowId), "cell", scope.rowId, scope.colId];
  }
}
