// Does the outside work the grid's state asks for, by calling the host's
// adapter. The only code that does.

import type { AdapterLevel, FetchAnswer, GridAdapter } from "../core/data-source";
import type { GridPath } from "../core/shared";
import { inStartOrder, type GridEffect, type GridResult, type GridState } from "../core/transition";
import type { LevelId } from "../selectors";
import type { EffectRunner } from "./runtime";

const nothingToCancel = () => {};

export function adapterEffects(adapter: GridAdapter): EffectRunner<GridState, GridEffect, GridResult> {
  // Written only by the `level` effect, and read by the fetches that run while it does.
  const adapterLevels = new Map<LevelId, AdapterLevel>();

  return {
    effectsOf: (state) => state.effects,
    inStartOrder,

    start(effect, emit) {
      switch (effect.kind) {
        case "outsideChanges":
          return adapter.onRowsChanged?.((path) => emit({ kind: "rowsChangedOutside", path })) ?? nothingToCancel;

        case "level": {
          const adapterLevel = openLevel(adapter, effect.path);
          adapterLevels.set(effect.level, adapterLevel);
          return () => {
            adapterLevels.delete(effect.level);
            adapterLevel.dispose?.();
          };
        }

        case "fetch": {
          const { level, stamp } = effect;
          const abort = new AbortController();
          let isOver = false;
          const onAnswer = (answer: FetchAnswer) => {
            const { nodes } = answer;
            isOver = true;
            emit({ kind: "rowsFetched", level, stamp, nodes });
          };
          const onFailure = (error: unknown) => {
            isOver = true;
            emit({ kind: "fetchFailed", level, stamp, error });
          };
          try {
            const answer = adapterLevels.get(level)!.fetch(abort.signal);
            if (isPromise(answer)) void answer.then(onAnswer).then(undefined, onFailure);
            else onAnswer(answer);
          } catch (error) {
            onFailure(error);
          }
          // Every fetch is cancelled once its result is in, when there is nothing left to abort.
          return () => {
            if (!isOver) abort.abort();
          };
        }
      }
    },
  };
}

/** The adapter's level. One it fails to make stands as a level whose every fetch fails with that error. */
function openLevel(adapter: GridAdapter, path: GridPath): AdapterLevel {
  try {
    return adapter.level(path);
  } catch (error) {
    return {
      fetch() {
        throw error;
      },
    };
  }
}

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as Promise<T> | null | undefined)?.then === "function";
}
