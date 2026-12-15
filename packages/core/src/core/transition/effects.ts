// The outside work a state asks for, as values. `transition` is pure, so it
// cannot call the host's adapter: the state lists what should be running, and
// the shell starts and cancels real work until the two agree. What comes of
// that work goes back into `transition` as a `GridResult`.

import type { LevelId, LevelLoad, Stamp } from "../../selectors";
import { PMap, type GridPath } from "../shared";

export type GridEffect =
  /** Listen for rows that change outside the grid. */
  | { readonly kind: "outsideChanges" }
  /** Hold the adapter's level for as long as this one is open. */
  | { readonly kind: "level"; readonly level: LevelId; readonly path: GridPath }
  /** Fetch a level's rows. */
  | { readonly kind: "fetch"; readonly level: LevelId; readonly stamp: Stamp };

/**
 * What an effect reports. A result names the fetch it is for, so one that
 * comes after its fetch was replaced, or its level closed, changes nothing.
 */
export type GridResult =
  /** `nodes` is whatever the adapter answered with. It is checked when rows are made of it. */
  | { readonly kind: "rowsFetched"; readonly level: LevelId; readonly stamp: Stamp; readonly nodes: unknown }
  | { readonly kind: "fetchFailed"; readonly level: LevelId; readonly stamp: Stamp; readonly error: unknown }
  | { readonly kind: "rowsChangedOutside"; readonly path: GridPath };

/**
 * The effects that should be running, each under a name that differs whenever
 * the work does: an effect whose name goes is cancelled, and a new name is
 * started.
 */
export type GridEffects = PMap<string, GridEffect>;

export const NO_EFFECTS: GridEffects = PMap.empty();

/** The effects of a live grid with no levels. */
export const GRID_EFFECTS: GridEffects = NO_EFFECTS.set("outsideChanges", { kind: "outsideChanges" });

type LoadingLevel = { readonly path: GridPath; readonly load: LevelLoad };

/** `effects` after one level went from `before` to `after`, where undefined is a level that is not open. */
export function withEffectsOfLevel(
  effects: GridEffects,
  level: LevelId,
  before: LoadingLevel | undefined,
  after: LoadingLevel | undefined,
): GridEffects {
  const stampBefore = before && fetchOf(before.load);
  const stamp = after && fetchOf(after.load);
  let next = effects;
  if (before && !after) next = next.delete(`level:${level}`);
  if (after && !before) next = next.set(`level:${level}`, { kind: "level", level, path: after.path });
  if (stamp !== stampBefore) {
    if (stampBefore !== undefined) next = next.delete(`fetch:${stampBefore}`);
    if (stamp !== undefined) next = next.set(`fetch:${stamp}`, { kind: "fetch", level, stamp });
  }
  return next;
}

/** The fetch that is out for a level, if one is. */
export function fetchOf(load: LevelLoad): Stamp | undefined {
  return load.status === "initialLoading" || load.status === "refreshing" ? load.fetch : undefined;
}

/** Sorts effects into the order to start them: a level before its fetch, and levels as they were opened. */
export function inStartOrder(a: GridEffect, b: GridEffect): number {
  return START_ORDER[a.kind] - START_ORDER[b.kind] || ("level" in a && "level" in b ? a.level - b.level : 0);
}

// Changes outside are listened for before any rows are read, so none is missed.
const START_ORDER: Readonly<Record<GridEffect["kind"], number>> = { outsideChanges: 0, level: 1, fetch: 2 };
