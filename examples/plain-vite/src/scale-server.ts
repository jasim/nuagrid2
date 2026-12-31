// The scale page's slow server: the rows of the orders are there at once, and the rows under an order or a line
// come after a while, as from a server that is asked for each order by itself.

import type { DataSource, FetchAnswer, InMemoryDataSource, LevelPath } from "@nuagrid2/core/react";

const ANSWER_MILLISECONDS = 300;
/** A browser keeps so many connections open to one server, and further requests wait. */
const REQUESTS_AT_A_TIME = 6;

export function createSlowServer(dataSource: InMemoryDataSource, rootPath: LevelPath): DataSource {
  const waiting: (() => void)[] = [];
  let openRequestCount = 0;

  function sendWaiting(): void {
    while (openRequestCount < REQUESTS_AT_A_TIME && waiting.length > 0) waiting.shift()!();
  }

  return {
    ...dataSource,
    fetch(request, signal) {
      if (request.path === rootPath) return dataSource.fetch(request, signal);
      return new Promise<FetchAnswer>((resolve, reject) => {
        waiting.push(() => {
          if (signal.aborted) return;
          openRequestCount++;
          const close = () => {
            openRequestCount--;
            sendWaiting();
          };
          const timer = setTimeout(() => {
            resolve(dataSource.fetch(request, signal));
            close();
          }, ANSWER_MILLISECONDS);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(signal.reason);
            close();
          });
        });
        sendWaiting();
      });
    },
  };
}
