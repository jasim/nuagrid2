// The outside work a state asks for, as values. `transition` is pure, so it
// cannot call the host's data source: the state lists what should be running, and
// the shell starts and cancels real work until the two agree. What comes of
// that work goes back into `transition` as an `EffectResult`.
//
// Nothing adds or takes away an effect by hand. `gridEffects` and
// `effectsOfLevel` say which a state has, from its facts. The state keeps the
// answer, because asking about every open level after each input would cost
// more the more levels are open, and `recomputeEffectsOfChangedLevels` asks
// again only about the grid and the levels that changed.
//
// The shell starts and cancels effects in no particular order. All the
// effects of one transition start in one pass that nothing interrupts, so no
// change from outside can come between them.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import {
  PersistentMap,
  type CommitOperation,
  type CommitResult,
  type LevelPath,
  type OutsideRowsChange,
  type Stamp,
} from "../shared";
import type { DraftGridState, GridChange } from "../transition";

export type GridEffect =
  /** Listen for rows that change outside the grid. */
  | { readonly kind: "outsideChanges" }
  /** Fetch the rows of the level at `path`. */
  | { readonly kind: "fetch"; readonly path: LevelPath; readonly stamp: Stamp }
  /**
   * Save changes to the rows of the level at `path`, which need not be open. At
   * most one is out for the whole grid. It is not called back: it stays until it
   * is answered or the grid ends, also when its level closes.
   */
  | {
      readonly kind: "commit";
      readonly path: LevelPath;
      readonly stamp: Stamp;
      readonly operations: readonly CommitOperation[];
    };

/**
 * Names one piece of outside work. It differs whenever the work does: an
 * effect whose ticket goes is cancelled, and a new ticket is started. A result
 * carries the ticket of its effect, so one that comes after its effect has
 * gone changes nothing.
 */
export type Ticket = string;

/** What each kind of effect reports. Listening and a fetch have a failure of their own: what the data source threw, or how it rejected. */
export type EffectResultOf = {
  /** Any number of them, one for each time the host says so; or one failure, when listening could not start. */
  readonly outsideChanges:
    | { readonly kind: "rowsChangedOutside"; readonly change: OutsideRowsChange }
    | { readonly kind: "outsideChangesFailed"; readonly error: unknown };
  /** `nodes` is whatever the data source answered with. It is checked when rows are made of it. */
  readonly fetch:
    | { readonly kind: "rowsFetched"; readonly nodes: unknown }
    | { readonly kind: "rowsFetchFailed"; readonly error: unknown };
  /**
   * Exactly one result for each of the effect's `operations`, in order. A call that failed gives
   * them too (`createCommitFailure`), and so does one whose answer was not as
   * `DataSource.commit` promises: `error` is then what was wrong with it.
   */
  readonly commit: {
    readonly kind: "commitAnswered";
    readonly results: readonly CommitResult[];
    readonly error?: Error;
  };
};
export type EffectResult = EffectResultOf[keyof EffectResultOf];

export type GridEffects = PersistentMap<Ticket, GridEffect>;

export const NO_EFFECTS: GridEffects = PersistentMap.empty();

/** The effect a ticket names, or undefined when the state no longer asks for it. */
export function effectFor(effects: GridEffects, ticket: Ticket): GridEffect | undefined {
  return effects.get(ticket);
}

/**
 * Whether `effects` holds a request the data source has not answered. Listening
 * for outside changes is not one: it lasts as long as the grid. It is also the
 * only effect that is not, so this looks at two effects at most.
 */
export function hasRequestOut(effects: GridEffects): boolean {
  return effects.some(isRequest);
}

function isRequest(effect: GridEffect): boolean {
  switch (effect.kind) {
    case "outsideChanges":
      return false;
    case "fetch":
    case "commit":
      return true;
  }
}

/** What an effect reports when starting it threw `error`. */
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

/** What a commit of `operations` reports when the call failed: whether any was saved is unclear, and `error` is why. */
export function createCommitFailure(operations: readonly CommitOperation[], error: unknown): EffectResultOf["commit"] {
  return { kind: "commitAnswered", results: operations.map(() => ({ kind: "unclear", reason: error })) };
}

/** Covers every field that makes an effect another piece of work. */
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

/** The effects that no open level has to ask for: listening, while the grid is live, and the commit that is out. Costs as much as there are writes not saved. */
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
  return fetchOut ? [{ kind: "fetch", path, stamp: fetchOut.stamp }] : [];
}

/** Every effect of a state, from nothing. Costs as much as there are levels. */
export function allEffects(state: DraftGridState): GridEffects {
  const effects = [
    ...gridEffects(state),
    ...OpenLevels.paths(state.openLevels).flatMap((path) => effectsOfLevel(state, path)),
  ];
  return effects.reduce((all, effect) => all.set(ticketOf(effect), effect), NO_EFFECTS);
}

/**
 * `effects`, which are those of `before`, brought up to date with `after`: the
 * grid's, and those of each level that opened, closed, or whose fetch started
 * or ended in `changes`. They follow from `sync`, so a transition that leaves
 * it alone keeps them. Costs as much as there are such levels.
 */
export function recomputeEffectsOfChangedLevels(
  effects: GridEffects,
  before: DraftGridState,
  after: DraftGridState,
  changes: readonly GridChange[],
): GridEffects {
  // Disposing closes every level without naming one, so the effects are made
  // afresh, which costs nothing with no level open.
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

/** `effects` with those of `effectsBefore` that are not in `effectsAfter` taken away, and the new ones of `effectsAfter` added. */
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
