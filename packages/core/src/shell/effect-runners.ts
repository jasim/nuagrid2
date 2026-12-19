// Does the outside work the grid's state asks for, by calling the host's
// data source. The only code that does. What a data source throws, the shell catches.

import type { DataSource, FetchAnswer } from "../core/data-source";
import type { EffectRunners } from "./runtime-shell";

const nothingToCancel = () => {};

export function createDataSourceEffectRunners(dataSource: DataSource): EffectRunners {
  return {
    outsideChanges(_effect, emit) {
      return dataSource.subscribeRowsChanged?.((change) => emit({ kind: "rowsChangedOutside", change })) ?? nothingToCancel;
    },

    fetch({ path }, emit) {
      const abort = new AbortController();
      let isOver = false;
      const onAnswer = ({ nodes }: FetchAnswer) => {
        isOver = true;
        emit({ kind: "rowsFetched", nodes });
      };
      const onFailure = (error: unknown) => {
        isOver = true;
        emit({ kind: "fetchFailed", error });
      };
      const answer = dataSource.fetch({ path }, abort.signal);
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
