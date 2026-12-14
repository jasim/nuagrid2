// Defines the addresses (`Topic`) that UI components can subscribe to, the
// invalidation scopes (`TopicScope`) that name either one topic or a coarse
// subtree of topics, and the invalidation reports (`InvalidatedTopics`) that
// carry affected scopes after a state update.
//
// Background:
// The grid keeps its state in one immutable object updated by a pure function.
// A rendered grid may have hundreds of mounted rows and cells, so components
// cannot re-render on every state update—each component watches only the narrow
// projection of state it displays.
//
// Where to use:
// - UI components and host code pass a `Topic<P>` when reading or subscribing
//   to a projection of grid state (for example, one cell's value and edit
//   state, or one level's list of row ids).
// - After each state update, `projections.invalidatedBy(state, changes)`
//   returns an `InvalidatedTopics` report built with `invalidate(...)` and
//   `scopes.*`, which the shell passes to `TopicWatchers.notify()` to wake
//   only matching subscribers.
//
// How it works:
// - `Topic<P>` is a tagged union naming one slice of the grid (grid-wide
//   status, cursor, a level's metadata/row order/selection, a single row, or a
//   single cell). The optional `_projection` type field lets TypeScript infer
//   the projected type `P` for a topic without adding any runtime overhead.
// - `TopicScope` extends `Topic` with four coarse subtree scopes (`levelAll`,
//   `everyRow`, `everyCell`, `rowCells`) so broad updates (like sorting a
//   level or replacing its rows) stay O(1) instead of enumerating thousands of
//   rows or cells.
// - `pathOfScope` maps any `Topic` or `TopicScope` to its hierarchical path so
//   a prefix query matches exactly the topics covered by `scopeCoversTopic`.
//
// Why it is designed this way:
// - One vocabulary (`TopicScope`) serves both producers (reporting what
//   changed) and consumers (`TopicWatchers` prefix queries and coverage
//   checks), with compiler-checked exhaustiveness across every variant.
// - `InvalidatedTopics` hides its representation behind `invalidate`,
//   `emptyInvalidatedTopics`, `unionInvalidatedTopics`, and
//   `invalidatedCoversTopic`.

import type { ColId, RowId } from "../core/shared";

export type LevelId = number;

export type Topic<P = unknown> = (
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
) & { readonly _projection?: () => P };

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

export type InvalidatedTopics = {
  readonly scopes: readonly TopicScope[];
};

/**
 * Constructors for the four coarse subtree `TopicScope` values.
 * Exact topics from `topics.*()` are already valid `TopicScope`s and can be
 * passed directly to `invalidate(...)`.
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

const EMPTY_INVALIDATION: InvalidatedTopics = { scopes: [] };

export function emptyInvalidatedTopics(): InvalidatedTopics {
  return EMPTY_INVALIDATION;
}

export function invalidate(...items: readonly TopicScope[]): InvalidatedTopics {
  return items.length === 0 ? EMPTY_INVALIDATION : { scopes: items };
}

/** Combine multiple `InvalidatedTopics` reports into one (for batched deliveries). */
export function unionInvalidatedTopics(
  reports: readonly InvalidatedTopics[],
): InvalidatedTopics {
  let nonEmptyCount = 0;
  let single: InvalidatedTopics = EMPTY_INVALIDATION;
  for (const report of reports) {
    if (report.scopes.length > 0) {
      nonEmptyCount++;
      single = report;
    }
  }
  if (nonEmptyCount === 0) return EMPTY_INVALIDATION;
  if (nonEmptyCount === 1) return single;

  const combined: TopicScope[] = [];
  for (const report of reports) {
    for (const scope of report.scopes) {
      combined.push(scope);
    }
  }
  return { scopes: combined };
}

/**
 * Hierarchical path for any `Topic` or `TopicScope`.
 * Invariant: `pathOfScope(scope)` is a prefix of `pathOfScope(topic)` iff
 * `scopeCoversTopic(scope, topic)` is true.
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

/** Does `invalidated` cover `topic`? */
export function invalidatedCoversTopic(
  invalidated: InvalidatedTopics,
  topic: Topic<unknown>,
): boolean {
  for (const scope of invalidated.scopes) {
    if (scopeCoversTopic(scope, topic)) return true;
  }
  return false;
}
