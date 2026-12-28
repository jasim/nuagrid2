// Declarative outside I/O work derived from `DraftGridState`.
//
// Because `transition` is pure, it never invokes `DataSource` methods directly.
// Instead, each `GridState` carries a `GridEffects` map keyed by `Ticket`
// describing every subscription, fetch, and commit that should currently be
// active. The shell reconciles live work against `state.effects` (starting new
// tickets and cancelling removed ones in one uninterrupted pass) and feeds
// outcomes back into `transition` as `EffectResult` values tagged with their
// `Ticket`.
//
// Effects are derived solely from `life`, `openLevels`, and `sync` rather than
// added or removed imperatively. `allEffects` derives the full set at startup, and
// `recomputeEffectsOfChangedLevels` updates only grid-level effects and levels
// touched in `changes` so transitions do not scan every open level.
//
// Example usage in `transition`:
//
//   const initialEffects = allEffects(initialState);
//   const nextEffects = recomputeEffectsOfChangedLevels(prevEffects, before, after, changes);
//   const active = effectFor(nextEffects, ticket);

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import {
  PersistentMap,
  type CommitOperation,
  type CommitResult,
  type LevelPath,
  type OutsideRowsChange,
  type PageRequest,
  type Query,
  type Stamp,
} from "../shared";
import type { DraftGridState, GridChange } from "../transition";

// ============================================================================
// Types
// ============================================================================

/** Persistent map of active effects keyed by `Ticket`. */
export type GridEffects = PersistentMap<Ticket, GridEffect>;

/** One unit of declarative I/O work desired by a `GridState`. */
export type GridEffect =
  /** Subscribe to `DataSource.subscribeRowsChanged` while the grid is `"live"`. */
  | { readonly kind: "outsideChanges" }
  /**
   * Fetch the rows of the open level at `path` for request `stamp`. `query` and
   * `page` are the level's own in `OpenLevels`. To change one, also replace the
   * fetch that is out: a new `stamp` is what makes the shell ask again.
   */
  | {
      readonly kind: "fetch";
      readonly path: LevelPath;
      readonly stamp: Stamp;
      readonly query: Query;
      readonly page: PageRequest;
    }
  /**
   * Commit `operations` for `path` (which may already be closed) for request
   * `stamp`. At most one commit effect is active across the grid, and it is
   * never cancelled until answered or the grid is disposed.
   */
  | {
      readonly kind: "commit";
      readonly path: LevelPath;
      readonly stamp: Stamp;
      readonly operations: readonly CommitOperation[];
    };

/**
 * Unique key for one active effect in `GridEffects` (`"outsideChanges"`,
 * `"fetch:<stamp>"`, or `"commit:<stamp>"`). When a ticket disappears from
 * `state.effects`, the shell cancels its work and `transition` ignores any
 * late result carrying that ticket.
 */
export type Ticket = string;

/** Union of all effect result payloads accepted by `transition`. */
export type EffectResult = EffectResultOf[keyof EffectResultOf];

/** Result payloads returned by the shell for each `GridEffect` kind. */
export type EffectResultOf = {
  /** Zero or more external change notifications, or one failure if subscribing threw. */
  readonly outsideChanges:
    | { readonly kind: "rowsChangedOutside"; readonly change: OutsideRowsChange }
    | { readonly kind: "outsideChangesFailed"; readonly error: unknown };
  /**
   * Raw `nodes` returned by `DataSource.fetch` (validated by
   * `ListedRows.replaceNodes`) and the raw `page` that came with them, which is
   * absent when the answer has none, or an error if fetching threw or rejected.
   */
  readonly fetch:
    | { readonly kind: "rowsFetched"; readonly nodes: unknown; readonly page?: unknown }
    | { readonly kind: "rowsFetchFailed"; readonly error: unknown };
  /**
   * One `CommitResult` per entry in the effect's `operations`, in the same
   * order. When `DataSource.commit` throws, rejects, or breaks its contract,
   * the shell synthesizes `"unclear"` entries via `createCommitFailure` and
   * attaches `error` for contract violations.
   */
  readonly commit: {
    readonly kind: "commitAnswered";
    readonly results: readonly CommitResult[];
    readonly error?: Error;
  };
};

// ============================================================================
// Constructors
// ============================================================================

/** Shared empty `GridEffects` map. */
export const NO_EFFECTS: GridEffects = PersistentMap.empty();

/** Derives the complete `GridEffects` map for `state` from scratch. Runs in `O(open levels + writes.length)`. */
export function allEffects(state: DraftGridState): GridEffects {
  const effects = [
    ...gridEffects(state),
    ...OpenLevels.paths(state.openLevels).flatMap((path) => effectsOfLevel(state, path)),
  ];
  return effects.reduce((all, effect) => all.set(ticketOf(effect), effect), NO_EFFECTS);
}

/** Builds the matching failure `EffectResult` when starting `effect` threw `error`. */
export function createFailure(effect: GridEffect, error: unknown): EffectResult {
  switch (effect.kind) {
    case "outsideChanges":
      return { kind: "outsideChangesFailed", error };
    case "fetch":
      return { kind: "rowsFetchFailed", error };
    case "commit":
      return createCommitFailure(effect.operations, error);
  }
}

/** Builds a `"commitAnswered"` result marking every operation in `operations` as `"unclear"` with `error` as its reason. */
export function createCommitFailure(operations: readonly CommitOperation[], error: unknown): EffectResultOf["commit"] {
  return { kind: "commitAnswered", results: operations.map(() => ({ kind: "unclear", reason: error })) };
}

// ============================================================================
// Reads
// ============================================================================

/** Returns the active `GridEffect` for `ticket`, or `undefined` if `ticket` is no longer active. */
export function effectFor(effects: GridEffects, ticket: Ticket): GridEffect | undefined {
  return effects.get(ticket);
}

/**
 * Returns `true` when `effects` contains at least one in-flight `"fetch"` or
 * `"commit"` request (ignoring the standing `"outsideChanges"` subscription).
 * Inspects at most two entries because `"outsideChanges"` is the only
 * non-request effect.
 */
export function hasRequestOut(effects: GridEffects): boolean {
  return effects.some(isRequest);
}

// ============================================================================
// Updates
// ============================================================================

/**
 * Incrementally updates `effects` from `before` to `after` by recomputing
 * grid-wide effects and level effects only for levels named in `"levels"` or
 * `"sync"`/`"load"` entries of `changes`. Returns `effects` unchanged when
 * `before.sync === after.sync` (unless `after.life === "disposed"`, which
 * clears all effects). Runs in `O(changed levels + writes.length)`.
 */
export function recomputeEffectsOfChangedLevels(
  effects: GridEffects,
  before: DraftGridState,
  after: DraftGridState,
  changes: readonly GridChange[],
): GridEffects {
  // Disposal closes every level without emitting individual `"levels"` changes, so rebuild the empty map directly.
  if (after.life === "disposed") return allEffects(after);
  if (before.sync === after.sync) return effects;
  const changedPaths = new Set<LevelPath>();
  for (const change of changes) {
    if (change.kind === "levels") changedPaths.add(change.path);
    if (change.kind === "sync" && change.change.kind === "load") changedPaths.add(change.change.path);
  }

  let next = replaceEffects(effects, gridEffects(before), gridEffects(after));
  for (const path of changedPaths)
    next = replaceEffects(next, effectsOfLevel(before, path), effectsOfLevel(after, path));
  return next;
}

// ============================================================================
// Internal
// ============================================================================

function isRequest(effect: GridEffect): boolean {
  switch (effect.kind) {
    case "outsideChanges":
      return false;
    case "fetch":
    case "commit":
      return true;
  }
}

/** Derives the unique `Ticket` identifying `effect`. */
function ticketOf(effect: GridEffect): Ticket {
  switch (effect.kind) {
    case "outsideChanges":
      return "outsideChanges";
    case "fetch":
      return `fetch:${effect.stamp}`;
    case "commit":
      return `commit:${effect.stamp}`;
  }
}

const LISTENING: GridEffect = { kind: "outsideChanges" };

/** Derives grid-wide effects (`outsideChanges` while live, plus any in-flight `commit`). Runs in `O(writes.length)`. */
function gridEffects({ life, sync }: DraftGridState): readonly GridEffect[] {
  if (life === "disposed") return [];
  const commit = DataSync.commitOut(sync);
  return commit
    ? [LISTENING, { kind: "commit", path: commit.path, stamp: commit.stamp, operations: commit.operations }]
    : [LISTENING];
}

function effectsOfLevel({ openLevels, sync }: DraftGridState, path: LevelPath): readonly GridEffect[] {
  if (!OpenLevels.isOpen(openLevels, path)) return [];
  const fetchOut = DataSync.fetchOut(sync, path);
  if (!fetchOut) return [];
  const query = OpenLevels.queryOf(openLevels, path);
  const page = OpenLevels.pageOf(openLevels, path);
  return [{ kind: "fetch", path, stamp: fetchOut.stamp, query, page }];
}

/** Removes tickets present in `effectsBefore` but absent from `effectsAfter`, and adds tickets new to `effectsAfter`. */
function replaceEffects(
  effects: GridEffects,
  effectsBefore: readonly GridEffect[],
  effectsAfter: readonly GridEffect[],
): GridEffects {
  const ticketsBefore = effectsBefore.map(ticketOf);
  const ticketsAfter = new Set(effectsAfter.map(ticketOf));
  let next = effects;
  for (const ticket of ticketsBefore) if (!ticketsAfter.has(ticket)) next = next.delete(ticket);
  for (const effect of effectsAfter)
    if (!ticketsBefore.includes(ticketOf(effect))) next = next.set(ticketOf(effect), effect);
  return next;
}
