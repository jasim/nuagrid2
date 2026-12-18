// The outside work a state asks for, as values. `transition` is pure, so it
// cannot call the host's data source: the state lists what should be running, and
// the shell starts and cancels real work until the two agree. What comes of
// that work goes back into `transition` as an `EffectResult`.
//
// Nothing adds or takes away an effect by hand. `GRID_EFFECTS` and
// `effectsOfLevel` say which a state has, from its facts. The state keeps the
// answer, because asking about every open level after each input would cost
// more the more levels are open, and `recomputeEffectsOfChangedLevels` asks
// again only about the levels that changed.

import { DataSync } from "../data-sync";
import { OpenLevels } from "../open-levels";
import { PMap, type LevelPath, type LevelId, type OutsideRowsChange, type Stamp } from "../shared";
import type { DraftGridState, GridChange } from "../transition";

export type GridEffect =
  /** Listen for rows that change outside the grid. */
  | { readonly kind: "outsideChanges" }
  /** Hold the data source's level for as long as this one is open. Another `attempt` asks the data source for it again. */
  | { readonly kind: "dataSourceLevel"; readonly levelId: LevelId; readonly path: LevelPath; readonly attempt: number }
  /** Fetch a level's rows. */
  | { readonly kind: "fetch"; readonly levelId: LevelId; readonly stamp: Stamp };

/**
 * Names one piece of outside work. It differs whenever the work does: an
 * effect whose ticket goes is cancelled, and a new ticket is started. A result
 * carries the ticket of its effect, so one that comes after its effect has
 * gone changes nothing.
 */
export type Ticket = string;

/** The work could not be done: what does it threw, or the host's answer was a failure. */
export type EffectFailed = { readonly kind: "failed"; readonly error: unknown };

/** What each kind of effect reports. */
export type EffectResultOf = {
  /** Any number of them, one for each time the host says so. */
  readonly outsideChanges: { readonly kind: "rowsChangedOutside"; readonly change: OutsideRowsChange } | EffectFailed;
  readonly dataSourceLevel: { readonly kind: "dataSourceLevelReceived" } | EffectFailed;
  /** `nodes` is whatever the data source answered with. It is checked when rows are made of it. */
  readonly fetch: { readonly kind: "rowsFetched"; readonly nodes: unknown } | EffectFailed;
};
export type EffectResult = EffectResultOf[keyof EffectResultOf];

export type GridEffects = PMap<Ticket, GridEffect>;

export const NO_EFFECTS: GridEffects = PMap.empty();

/** Covers every field that makes an effect another piece of work. */
function ticketOf(effect: GridEffect): Ticket {
  switch (effect.kind) {
    case "outsideChanges":
      return "outsideChanges";
    case "dataSourceLevel":
      return `dataSourceLevel:${effect.levelId}:${effect.attempt}`;
    case "fetch":
      return `fetch:${effect.stamp}`;
  }
}

/** The effects of a live grid that belong to no one level. */
const GRID_EFFECTS: readonly GridEffect[] = [{ kind: "outsideChanges" }];

function effectsOfLevel({ openLevels, sync }: DraftGridState, levelId: LevelId): readonly GridEffect[] {
  const level = OpenLevels.byId(openLevels, levelId);
  if (!level) return [];
  const { path, attempt } = level;
  const held: GridEffect = { kind: "dataSourceLevel", levelId, path, attempt };
  const load = DataSync.loadAt(sync, path);
  return load && "stamp" in load ? [held, { kind: "fetch", levelId, stamp: load.stamp }] : [held];
}

/** Every effect of a live grid, from nothing. Costs as much as there are levels. */
export function allEffects(state: DraftGridState): GridEffects {
  const effects = [...GRID_EFFECTS, ...OpenLevels.ids(state.openLevels).flatMap((id) => effectsOfLevel(state, id))];
  return effects.reduce((all, effect) => all.set(ticketOf(effect), effect), NO_EFFECTS);
}

/** `effects`, which are those of `before`, brought up to date with `after`. Costs as much as there are levels in `changes`. */
export function recomputeEffectsOfChangedLevels(
  effects: GridEffects,
  before: DraftGridState,
  after: DraftGridState,
  changes: readonly GridChange[],
): GridEffects {
  if (after.life === "disposed") return NO_EFFECTS;
  const levels = new Set<LevelId>();
  for (const each of changes) if ("levelId" in each) levels.add(each.levelId);

  let next = effects;
  for (const levelId of levels) {
    const beforeTickets = effectsOfLevel(before, levelId).map(ticketOf);
    const afterEffects = effectsOfLevel(after, levelId);
    const afterTickets = new Set(afterEffects.map(ticketOf));
    for (const ticket of beforeTickets) if (!afterTickets.has(ticket)) next = next.delete(ticket);
    for (const effect of afterEffects) if (!beforeTickets.includes(ticketOf(effect))) next = next.set(ticketOf(effect), effect);
  }
  return next;
}

/** Sorts effects into the order to start them: a level before its fetch, and levels as they were opened. */
export function compareStartOrder(a: GridEffect, b: GridEffect): number {
  return START_ORDER[a.kind] - START_ORDER[b.kind] || ("levelId" in a && "levelId" in b ? a.levelId - b.levelId : 0);
}

// Changes outside are listened for before any rows are read, so none is missed.
const START_ORDER: Readonly<Record<GridEffect["kind"], number>> = { outsideChanges: 0, dataSourceLevel: 1, fetch: 2 };
