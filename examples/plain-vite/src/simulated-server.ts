// The rows in memory, behind a simulated server that behaves as the page chooses, so that what
// the grid shows of a slow, refused or lost save can be seen without one.

import type { DataSource, FetchAnswer, InMemoryDataSource, LevelPath } from "@strata/core/react";

export type ServerBehavior = {
  /** A fetch takes `FETCH_MS`. Otherwise it is answered at once. */
  readonly hasSlowFetches: boolean;
  /** A save takes `SAVE_MS`. Otherwise it is answered at once. */
  readonly hasSlowSaves: boolean;
  readonly saves: "made" | "refused" | "lost";
};

export const WELL_BEHAVED: ServerBehavior = { hasSlowFetches: false, hasSlowSaves: false, saves: "made" };

/** Longer than a save, so that rows read before a save can come after it. */
const FETCH_MS = 5_000;
const SAVE_MS = 3_000;

/** `rows`, answering as `readBehavior` says when it is asked. `onFetch` is told of each fetch. */
export function createSimulatedServer(
  rows: InMemoryDataSource,
  readBehavior: () => ServerBehavior,
  onFetch: (path: LevelPath) => void,
): DataSource {
  return {
    ...rows,
    fetch(request, signal) {
      onFetch(request.path);
      // The rows are read now, as a server reads them, and sent later.
      const answer = rows.fetch(request, signal);
      return readBehavior().hasSlowFetches ? after(FETCH_MS, (): FetchAnswer | Promise<FetchAnswer> => answer) : answer;
    },
    commit(path, ops) {
      const { hasSlowSaves, saves } = readBehavior();
      const save = () => {
        switch (saves) {
          case "made":
            return rows.commit(path, ops);
          case "refused":
            return ops.map(() => ({ status: "refused" as const, reason: "The order is locked" }));
          case "lost":
            throw new Error("The connection dropped");
        }
      };
      return hasSlowSaves ? after(SAVE_MS, save) : save();
    },
  };
}

function after<Answer>(delayMilliseconds: number, answer: () => Answer | Promise<Answer>): Promise<Answer> {
  return new Promise<void>((resolve) => setTimeout(resolve, delayMilliseconds)).then(answer);
}
