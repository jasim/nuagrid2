// Defines what a UI component can watch (`Topic`) and how the core reports
// what may have changed after a state update (`TopicScope`, `Invalidation`).
//
// Mental model:
//   Command ─▶ transition(state, cmd) ─▶ { state, topics, notices, reply }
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
// - `Invalidation` carries affected scopes and provides `none`, `of`, `union`,
//   and `covers`.
// - `pathOfScope` maps any `Topic` or `TopicScope` to a hierarchical path used
//   by the shell's `SnapshotStore` prefix index so prefix lookup matches
//   `scopeCoversTopic` identically.

import type { ColId, RowId } from "../core/shared";

// TEMPORARY (pre-core): move `LevelId` to `core/shared` (or `core/levels`) once core state modules exist.
export type LevelId = number;

export type Topic<V = unknown> = (
  | { readonly t: "grid" }
  | { readonly t: "levels" }
  | { readonly t: "cursor" }
  | { readonly t: "level"; readonly level: LevelId }
  | { readonly t: "sequence"; readonly level: LevelId }
  | { readonly t: "rows"; readonly level: LevelId }
  | { readonly t: "selection"; readonly level: LevelId }
  | { readonly t: "row"; readonly level: LevelId; readonly row: RowId }
  | { readonly t: "rowData"; readonly level: LevelId; readonly row: RowId }
  | {
      readonly t: "cell";
      readonly level: LevelId;
      readonly row: RowId;
      readonly col: ColId;
    }
) & { readonly _view?: () => V };

/**
 * Either one exact `Topic` or a coarse subtree of topics in a level/row:
 * - `levelAll`: every topic under `level`
 * - `everyRow`: every `row` topic under `level` (does not cover `rowData`)
 * - `everyCell`: every `cell` topic under `level`
 * - `rowCells`: every `cell` topic under `(level, row)`
 */
export type TopicScope =
  | Topic<unknown>
  | { readonly t: "levelAll"; readonly level: LevelId }
  | { readonly t: "everyRow"; readonly level: LevelId }
  | { readonly t: "everyCell"; readonly level: LevelId }
  | { readonly t: "rowCells"; readonly level: LevelId; readonly row: RowId };

/**
 * Constructors for the four coarse subtree `TopicScope` values.
 * Exact topics from `topics.*()` are already valid `TopicScope`s and can be
 * passed directly to `Invalidation.of(...)`.
 */
export const scopes = {
  levelAll: (level: LevelId): TopicScope => ({ t: "levelAll", level }),
  everyRow: (level: LevelId): TopicScope => ({ t: "everyRow", level }),
  everyCell: (level: LevelId): TopicScope => ({ t: "everyCell", level }),
  rowCells: (level: LevelId, row: RowId): TopicScope => ({
    t: "rowCells",
    level,
    row,
  }),
};

export type Invalidation = {
  readonly scopes: readonly TopicScope[];
};

const NONE: Invalidation = { scopes: [] };

/** Build, combine, and query `Invalidation` reports. */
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

  /** Does `invalidation` cover `topic`? */
  covers(invalidation: Invalidation, topic: Topic<unknown>): boolean {
    for (const scope of invalidation.scopes) {
      if (scopeCoversTopic(scope, topic)) return true;
    }
    return false;
  },
};

/**
 * Hierarchical path for any `Topic` or `TopicScope` (used by the shell's
 * prefix index). Invariant: `pathOfScope(scope)` is a prefix of
 * `pathOfScope(topic)` iff `scopeCoversTopic(scope, topic)` is true.
 */
export function pathOfScope(scope: TopicScope): readonly unknown[] {
  switch (scope.t) {
    case "grid":
      return ["grid"];
    case "levels":
      return ["levels"];
    case "cursor":
      return ["cursor"];
    case "levelAll":
      return ["level", scope.level];
    case "level":
      return ["level", scope.level, "level"];
    case "sequence":
      return ["level", scope.level, "sequence"];
    case "rows":
      return ["level", scope.level, "rows"];
    case "selection":
      return ["level", scope.level, "selection"];
    case "everyRow":
      return ["level", scope.level, "row"];
    case "row":
      return ["level", scope.level, "row", scope.row];
    case "rowData":
      return ["level", scope.level, "rowData", scope.row];
    case "everyCell":
      return ["level", scope.level, "cell"];
    case "rowCells":
      return ["level", scope.level, "cell", scope.row];
    case "cell":
      return ["level", scope.level, "cell", scope.row, scope.col];
  }
}

/** Authoritative containment check: does `scope` cover `topic`? */
export function scopeCoversTopic(
  scope: TopicScope,
  topic: Topic<unknown>,
): boolean {
  switch (scope.t) {
    case "grid":
      return topic.t === "grid";
    case "levels":
      return topic.t === "levels";
    case "cursor":
      return topic.t === "cursor";
    case "levelAll":
      return "level" in topic && topic.level === scope.level;
    case "level":
      return topic.t === "level" && topic.level === scope.level;
    case "sequence":
      return topic.t === "sequence" && topic.level === scope.level;
    case "rows":
      return topic.t === "rows" && topic.level === scope.level;
    case "selection":
      return topic.t === "selection" && topic.level === scope.level;
    case "everyRow":
      return topic.t === "row" && topic.level === scope.level;
    case "row":
      return (
        topic.t === "row" &&
        topic.level === scope.level &&
        topic.row === scope.row
      );
    case "rowData":
      return (
        topic.t === "rowData" &&
        topic.level === scope.level &&
        topic.row === scope.row
      );
    case "everyCell":
      return topic.t === "cell" && topic.level === scope.level;
    case "rowCells":
      return (
        topic.t === "cell" &&
        topic.level === scope.level &&
        topic.row === scope.row
      );
    case "cell":
      return (
        topic.t === "cell" &&
        topic.level === scope.level &&
        topic.row === scope.row &&
        topic.col === scope.col
      );
  }
}
