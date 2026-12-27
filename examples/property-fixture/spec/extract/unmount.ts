// What a mounted grid holds of the page and its source, and an unmounted one must not.
import { extract, type State } from "@antithesishq/bombadil/browser";
import type {} from "../../src/fixture.ts";
import { isGridMounted } from "./dom.ts";

export type UnmountDigest = {
  isGridMounted: boolean;
  /** Fetches that were neither answered nor aborted. */
  awaitedFetchCount: number;
  /** Fetches that were ever sent. */
  sentFetchCount: number;
  subscriptionCount: number;
  listenerCount: number;
  listenerCountBeforeGrid: number;
};

export const unmount = extract(({ document, window }: State): UnmountDigest => {
  const { store, countPageListeners, listenerCountBeforeGrid } = window.fixture;
  return {
    isGridMounted: isGridMounted(document),
    awaitedFetchCount: store.unansweredFetches().filter(({ isAborted }) => !isAborted).length,
    sentFetchCount: store.sentFetchCount(),
    subscriptionCount: store.subscriptionCount(),
    listenerCount: countPageListeners(),
    listenerCountBeforeGrid,
  };
});
