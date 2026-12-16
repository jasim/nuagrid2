// Defines what a UI component can watch (`Topic`) and how the core reports
// what may have changed after a state update (`TopicScope`, `Invalidation`).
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
//   `Topic` so the core can emit targeted `Invalidation` scopes and
//   `SnapshotStore` only re-runs selectors under affected prefixes.
//
// - `Topic<V>` names one exact UI slice (the grid, cursor, one level, one row,
//   or one cell). The phantom `_view` field lets TypeScript infer `V` with
//   zero runtime cost.
// - `TopicScope` is either one exact `Topic` or one of four coarse subtrees
//   (`levelAll`, `everyRow`, `everyCell`, `rowCells`) so broad updates stay
//   O(1) to emit.
// - `Invalidation` carries affected scopes and provides `none`, `of`, and
//   `union`.
// - `pathOfScope` maps any `Topic` or `TopicScope` to a hierarchical path used
//   by the shell's `SnapshotStore` prefix index. A scope covers every topic
//   whose path starts with the scope's path.
//
// Subscriptions do not nest. A subscriber to `level` is not notified when a row
// or cell in that level changes. Subtree scopes such as `levelAll` only report
// changes, and do not cover the levels under a row, which have their own ids.

import type { ColId, LevelId, RowId } from "../core/shared";

export type Topic<V = unknown> = (
  | { readonly kind: "grid" }
  | { readonly kind: "levels" }
  | { readonly kind: "cursor" }
  | { readonly kind: "level"; readonly levelId: LevelId }
  | { readonly kind: "sequence"; readonly levelId: LevelId }
  | { readonly kind: "rows"; readonly levelId: LevelId }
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
 * Either one exact `Topic` or a coarse subtree of topics in a level/row:
 * - `levelAll`: every topic under `levelId`
 * - `everyRow`: every `row` topic under `levelId` (does not cover `rowValues`)
 * - `everyCell`: every `cell` topic under `levelId`
 * - `rowCells`: every `cell` topic under `(levelId, rowId)`
 */
export type TopicScope =
  | Topic<unknown>
  | { readonly kind: "levelAll"; readonly levelId: LevelId }
  | { readonly kind: "everyRow"; readonly levelId: LevelId }
  | { readonly kind: "everyCell"; readonly levelId: LevelId }
  | { readonly kind: "rowCells"; readonly levelId: LevelId; readonly rowId: RowId };

/**
 * Constructors for the four coarse subtree `TopicScope` values.
 * Exact topics from `topics.*()` are already valid `TopicScope`s and can be
 * passed directly to `Invalidation.of(...)`.
 */
export const scopes = {
  levelAll: (levelId: LevelId): TopicScope => ({ kind: "levelAll", levelId }),
  everyRow: (levelId: LevelId): TopicScope => ({ kind: "everyRow", levelId }),
  everyCell: (levelId: LevelId): TopicScope => ({ kind: "everyCell", levelId }),
  rowCells: (levelId: LevelId, rowId: RowId): TopicScope => ({
    kind: "rowCells",
    levelId,
    rowId,
  }),
};

export type Invalidation = {
  readonly scopes: readonly TopicScope[];
};

const NONE: Invalidation = { scopes: [] };

/** Build and combine `Invalidation` reports. */
export const Invalidation = {
  none: NONE,

  of(...items: readonly TopicScope[]): Invalidation {
    return items.length === 0 ? NONE : { scopes: items };
  },

  /** Combine multiple invalidations into one (for batched deliveries). */
  union(reports: readonly Invalidation[]): Invalidation {
    let nonEmptyCount = 0;
    let single: Invalidation = NONE;
    for (const report of reports) {
      if (report.scopes.length > 0) {
        nonEmptyCount++;
        single = report;
      }
    }
    if (nonEmptyCount === 0) return NONE;
    if (nonEmptyCount === 1) return single;

    const combined: TopicScope[] = [];
    for (const report of reports) {
      for (const scope of report.scopes) {
        combined.push(scope);
      }
    }
    return { scopes: combined };
  },
};

/**
 * Hierarchical path for any `Topic` or `TopicScope` (used by the shell's
 * prefix index). `pathOfScope(scope)` is a prefix of `pathOfScope(topic)` iff
 * `scope` covers `topic`; `snapshot-store.fc.test.ts` checks this against an
 * independent statement of the rule. Two topics name the same thing iff their
 * paths are equal part by part, which React's `useTopic` relies on; the tuple
 * type keeps the number of parts to the five it compares.
 */
export function pathOfScope(scope: TopicScope): readonly [unknown?, unknown?, unknown?, unknown?, unknown?] {
  switch (scope.kind) {
    case "grid":
      return ["grid"];
    case "levels":
      return ["levels"];
    case "cursor":
      return ["cursor"];
    case "levelAll":
      return ["level", scope.levelId];
    case "level":
      return ["level", scope.levelId, "level"];
    case "sequence":
      return ["level", scope.levelId, "sequence"];
    case "rows":
      return ["level", scope.levelId, "rows"];
    case "everyRow":
      return ["level", scope.levelId, "row"];
    case "row":
      return ["level", scope.levelId, "row", scope.rowId];
    case "rowValues":
      return ["level", scope.levelId, "rowValues", scope.rowId];
    case "everyCell":
      return ["level", scope.levelId, "cell"];
    case "rowCells":
      return ["level", scope.levelId, "cell", scope.rowId];
    case "cell":
      return ["level", scope.levelId, "cell", scope.rowId, scope.colId];
  }
}
