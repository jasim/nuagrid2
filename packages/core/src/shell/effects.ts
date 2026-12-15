// Does the outside work the grid's state asks for, by calling the host's
// adapter. The only code that does. What an adapter throws, the shell catches.

import type { AdapterLevel, FetchAnswer, GridAdapter } from "../core/data-source";
import type { LevelId } from "../core/shared";
import type { EffectHandlers } from "./runtime";

const nothingToCancel = () => {};

export function adapterHandlers(adapter: GridAdapter): EffectHandlers {
  // Written only by `level`, and read by the fetches that run while it does.
  const adapterLevels = new Map<LevelId, AdapterLevel>();

  return {
    outsideChanges(_effect, emit) {
      return adapter.onRowsChanged?.((path) => emit({ kind: "rowsChangedOutside", path })) ?? nothingToCancel;
    },

    level({ level, path }, emit) {
      const adapterLevel = adapter.level(path);
      adapterLevels.set(level, adapterLevel);
      emit({ kind: "attached" });
      return () => {
        adapterLevels.delete(level);
        adapterLevel.dispose?.();
      };
    },

    fetch({ level }, emit) {
      const abort = new AbortController();
      let isOver = false;
      const onAnswer = ({ nodes }: FetchAnswer) => {
        isOver = true;
        emit({ kind: "rowsFetched", nodes });
      };
      const onFailure = (error: unknown) => {
        isOver = true;
        emit({ kind: "failed", error });
      };
      // The state asks for a fetch only once the level is attached.
      const answer = adapterLevels.get(level)!.fetch(abort.signal);
      if (isPromise(answer)) void answer.then(onAnswer).then(undefined, onFailure);
      else onAnswer(answer);
      // Every fetch is cancelled once its result is in, when there is nothing left to abort.
      return () => {
        if (!isOver) abort.abort();
      };
    },
  };
}

function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as Promise<T> | null | undefined)?.then === "function";
}
