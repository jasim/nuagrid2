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
import { PMap, type LevelPath, type LevelId, type OutsideRowsChange, type Stamp } from "../shared";
import type { DraftGridState, GridChange } from "../transition";

export type GridEffect =
  /** Listen for rows that change outside the grid. */
  | { readonly kind: "outsideChanges" }
  /** Fetch a level's rows. `path` names the level to the data source. */
  | { readonly kind: "fetch"; readonly levelId: LevelId; readonly path: LevelPath; readonly stamp: Stamp };

/**
 * Names one piece of outside work. It differs whenever the work does: an
 * effect whose ticket goes is cancelled, and a new ticket is started. A result
 * carries the ticket of its effect, so one that comes after its effect has
 * gone changes nothing.
 */
export type Ticket = string;

/** What each kind of effect reports. Each kind has its own failure: what the data source threw, or how it rejected. */
export type EffectResultOf = {
  /** Any number of them, one for each time the host says so; or one failure, when listening could not start. */
  readonly outsideChanges:
    | { readonly kind: "rowsChangedOutside"; readonly change: OutsideRowsChange }
    | { readonly kind: "outsideChangesFailed"; readonly error: unknown };
  /** `nodes` is whatever the data source answered with. It is checked when rows are made of it. */
  readonly fetch: { readonly kind: "rowsFetched"; readonly nodes: unknown } | { readonly kind: "fetchFailed"; readonly error: unknown };
};
export type EffectResult = EffectResultOf[keyof EffectResultOf];

export type GridEffects = PMap<Ticket, GridEffect>;

export const NO_EFFECTS: GridEffects = PMap.empty();

/** The effect a ticket names, or undefined when the state no longer asks for it. */
export function effectFor(effects: GridEffects, ticket: Ticket): GridEffect | undefined {
  return effects.get(ticket);
}

/** What an effect reports when starting it threw `error`. */
export function createFailure(effect: GridEffect, error: unknown): EffectResult {
  switch (effect.kind) {
    case "outsideChanges":
      return { kind: "outsideChangesFailed", error };
    case "fetch":
      return { kind: "fetchFailed", error };
  }
}

/** Covers every field that makes an effect another piece of work. */
function ticketOf(effect: GridEffect): Ticket {
  switch (effect.kind) {
    case "outsideChanges":
      return "outsideChanges";
    case "fetch":
      return `fetch:${effect.stamp}`;
  }
}

const LIVE_GRID_EFFECTS: readonly GridEffect[] = [{ kind: "outsideChanges" }];

/** The effects that belong to no one level: listening, while the grid is live. */
function gridEffects({ life }: DraftGridState): readonly GridEffect[] {
  return life === "disposed" ? [] : LIVE_GRID_EFFECTS;
}

function effectsOfLevel({ openLevels, sync }: DraftGridState, levelId: LevelId): readonly GridEffect[] {
  const level = OpenLevels.byId(openLevels, levelId);
  if (!level) return [];
  const { path } = level;
  return DataSync.requestsOut(sync, levelId).fetches.map(({ stamp }): GridEffect => ({ kind: "fetch", levelId, path, stamp }));
}

/** Every effect of a state, from nothing. Costs as much as there are levels. */
export function allEffects(state: DraftGridState): GridEffects {
  const effects = [...gridEffects(state), ...OpenLevels.ids(state.openLevels).flatMap((id) => effectsOfLevel(state, id))];
  return effects.reduce((all, effect) => all.set(ticketOf(effect), effect), NO_EFFECTS);
}

/**
 * `effects`, which are those of `before`, brought up to date with `after`: the
 * grid's on every transition, and those of each level a change names. Costs as
 * much as there are levels in `changes`.
 */
export function recomputeEffectsOfChangedLevels(
  effects: GridEffects,
  before: DraftGridState,
  after: DraftGridState,
  changes: readonly GridChange[],
): GridEffects {
  // Disposing closes every level without naming one.
  if (after.life === "disposed") return NO_EFFECTS;
  const levels = new Set<LevelId>();
  for (const { levelId } of changes) if (levelId !== null) levels.add(levelId);

  let next = replaceEffects(effects, gridEffects(before), gridEffects(after));
  for (const levelId of levels) next = replaceEffects(next, effectsOfLevel(before, levelId), effectsOfLevel(after, levelId));
  return next;
}

/** `effects` with those of `beforeEffects` that are not in `afterEffects` taken away, and the new ones of `afterEffects` added. */
function replaceEffects(effects: GridEffects, beforeEffects: readonly GridEffect[], afterEffects: readonly GridEffect[]): GridEffects {
  const beforeTickets = beforeEffects.map(ticketOf);
  const afterTickets = new Set(afterEffects.map(ticketOf));
  let next = effects;
  for (const ticket of beforeTickets) if (!afterTickets.has(ticket)) next = next.delete(ticket);
  for (const effect of afterEffects) if (!beforeTickets.includes(ticketOf(effect))) next = next.set(ticketOf(effect), effect);
  return next;
}
