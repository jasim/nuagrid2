// Invalidation: the topics whose views may have changed after a transition,
// named one by one or many at once by a `TopicSet`. `invalidatedBy` makes one,
// and the shell's store walks its paths.
//
// A topic or set covers a topic when its `topicPathOf` is a prefix of the
// topic's. The product states that rule once, in the store's prefix walk; the
// tests state it again, apart, in `testing/covers.ts`, and judge the store by it.
//
// In this file: Types, then Constructors, Reads and Updates, then Internal.

import { topicPathOf, type Topic, type TopicSet } from "./topics";

// ============================================================================
// Types
// ============================================================================

/**
 * By convention, only the functions here read its fields or make a new one. The
 * topics and sets in it may overlap. It holds its own and those of the
 * invalidations it was joined from, so that `union` costs the same however much
 * each holds: a shell joins one for each transition of a batch.
 */
export type Invalidation = {
  readonly scopes: readonly (Topic | TopicSet)[];
  readonly joined: readonly Invalidation[];
};

// ============================================================================
// Constructors
// ============================================================================

/** Nothing may have changed. */
export const NONE: Invalidation = { scopes: [], joined: [] };

/** These topics and sets of topics may have changed. An array, so that a transition that opens many levels names them all. */
export function create(scopes: readonly (Topic | TopicSet)[]): Invalidation {
  return scopes.length === 0 ? NONE : { scopes, joined: [] };
}

// ============================================================================
// Reads
// ============================================================================

/** Calls `visitTopicPath` with the path of each topic and set, as the shell's store walks them. */
export function forEachTopicPath(
  invalidation: Invalidation,
  visitTopicPath: (path: ReturnType<typeof topicPathOf>) => void,
): void {
  forEachScope(invalidation, (scope) => visitTopicPath(topicPathOf(scope)));
}

// ============================================================================
// Updates
// ============================================================================

/** What may have changed in either. */
export function union(a: Invalidation, b: Invalidation): Invalidation {
  if (a === NONE) return b;
  if (b === NONE) return a;
  return { scopes: [], joined: [a, b] };
}

// ============================================================================
// Internal
// ============================================================================

/** Each topic and set, in the order they were named, `a`'s before `b`'s in `union(a, b)`. Iterative, as a batch may join thousands. */
function forEachScope(invalidation: Invalidation, visitScope: (scope: Topic | TopicSet) => void): void {
  const pending = [invalidation];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { scopes, joined } = next;
    for (const scope of scopes) visitScope(scope);
    for (let index = joined.length - 1; index >= 0; index--) pending.push(joined[index]);
  }
}
