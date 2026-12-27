// Bombadil browser properties for a grid that is unmounted at any moment, and
// for the one mounted after it. The rules of the loading spec, which run beside
// these, say that the later grid shows the source's rows.
import { always, eventually, type Formula } from "@antithesishq/bombadil";
import type { LastAction } from "../extract/last-action.ts";
import { loading, type LoadingDigest } from "../extract/loading.ts";
import { unmount, type UnmountDigest } from "../extract/unmount.ts";
import { CHANGE_ROWS, FAIL_FETCH } from "../lib/loading-actions.ts";
import { afterEachAction, isClickOn, REACH_SECONDS, reached } from "../lib/steps.ts";
import { MOUNT_TOGGLE } from "../lib/unmount-actions.ts";

type Step = (before: UnmountDigest, action: LastAction, after: UnmountDigest) => boolean;

const page = () => unmount.current as UnmountDigest;

/** An unmounted grid waits for no fetch and does not listen to its source. A mounted one listens once. */
export const gridHoldsItsSourceWhileMounted: Formula = always(() => {
  const { isGridMounted, subscriptionCount, awaitedFetchCount } = page();
  return isGridMounted ? subscriptionCount === 1 : subscriptionCount === 0 && awaitedFetchCount === 0;
});

export const noFetchIsSentWhileUnmounted: Formula = afterEachAction(
  page,
  (before, _action, after) =>
    before.isGridMounted || after.isGridMounted || after.sentFetchCount === before.sentFetchCount,
);

/** The grid adds no listener of its own today: React holds those of the page from before it is mounted. This is for the first that it adds. */
export const unmountedGridLeavesNoListener: Formula = always(() => {
  const { isGridMounted, listenerCount, listenerCountBeforeGrid } = page();
  return isGridMounted || listenerCount === listenerCountBeforeGrid;
});

const isCustom = (action: LastAction, name: string) => action.kind === "custom" && action.name === name;
const isGridAtRestWithLines = () =>
  page().isGridMounted &&
  page().awaitedFetchCount === 0 &&
  (loading.current as LoadingDigest).mountedLevels.some(({ label, rows }) => label !== "orders" && rows.length > 0);
const isUnmountWithFetchOut: Step = (before, action) =>
  before.isGridMounted && before.awaitedFetchCount > 0 && isClickOn(action, MOUNT_TOGGLE);

export const reachUnmountWithFetchOut: Formula = reached(page, isUnmountWithFetchOut);
export const reachMountAgain: Formula = reached(
  page,
  (before, action) => !before.isGridMounted && isClickOn(action, MOUNT_TOGGLE),
);
/** A grid mounted after another has every answer, with lines shown, so that the loading rules have judged it. */
export const reachLaterGridShowsLines: Formula = eventually(
  () => !page().isGridMounted && eventually(isGridAtRestWithLines).within(REACH_SECONDS / 2, "seconds"),
).within(REACH_SECONDS / 2, "seconds");
export const reachChangeWhileUnmounted: Formula = reached(
  page,
  (before, action) => !before.isGridMounted && isCustom(action, CHANGE_ROWS),
);
export const reachFailureWhileUnmounted: Formula = reached(
  page,
  (before, action) => !before.isGridMounted && isCustom(action, FAIL_FETCH),
);
