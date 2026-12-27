// Bombadil browser properties for a grid whose source answers late, fails, and
// changes under it. The page's store of orders and lines is the judge: what is
// drawn is compared with it, and never with the grid's own state.
import { always, type Formula } from "@antithesishq/bombadil";
import type { RowsCommand, UnansweredFetch } from "../../src/orders-store.ts";
import { keyboard, type KeyboardDigest } from "../extract/keyboard.ts";
import type { LastAction } from "../extract/last-action.ts";
import { loading, type LoadingDigest } from "../extract/loading.ts";
import { KEY, REFETCH_BUTTON } from "../lib/keyboard-actions.ts";
import { ANSWER_FETCH, CHANGE_ROWS, FAIL_FETCH } from "../lib/loading-actions.ts";
import { afterEachAction, isClickOn, isClickOnA, isFocusMoveByUser, isKey, reached } from "../lib/steps.ts";

type Page = LoadingDigest & Pick<KeyboardDigest, "focus">;
type Step = (before: Page, action: LastAction, after: Page) => boolean;

const page = (): Page => ({ ...(loading.current as LoadingDigest), focus: (keyboard.current as KeyboardDigest).focus });

const mountedLevel = ({ mountedLevels }: Page, label: string) => mountedLevels.find((level) => level.label === label);
/** In a mounted grid, the orders and the lines of each expanded order. */
const shownLevels = ({ isGridMounted, expandedOrderKeys }: Page) =>
  isGridMounted ? ["orders", ...expandedOrderKeys.map((orderKey) => `lines of ${orderKey}`)] : [];
/** The levels of the fetches the grid still wants answered. */
const awaitedLevels = ({ source }: Page) =>
  source.unansweredFetches.filter(({ isAborted }) => !isAborted).map(({ levelLabel }) => levelLabel);
const isInGrid = ({ focus }: Page) => focus !== "host" && focus !== "body";

/**
 * With no answer to wait for, a shown level has the source's rows, in its order
 * and with its text, or says that it could not have them. A level without rows
 * may be left out. An order that a failed refresh keeps drawn may have left the
 * source, which then has no lines to compare.
 */
export const shownLevelsHaveTheSourcesRows: Formula = always(() => {
  const now = page();
  if (awaitedLevels(now).length > 0) return true;
  return (
    now.mountedLevels.every(({ label }) => shownLevels(now).includes(label)) &&
    shownLevels(now).every((label) => {
      const level = mountedLevel(now, label);
      if (now.source.failedLevels.includes(label)) return level?.isErrorShown === true;
      const sourceRows = now.source.rowsByLevel[label];
      return sourceRows === undefined || JSON.stringify(level?.rows ?? []) === JSON.stringify(sourceRows);
    })
  );
});

export const noRowIsMountedTwice: Formula = always(() => page().mountedRowCount === page().differentRowCount);

/** A level is busy exactly while its fetch is unanswered, and offers Retry exactly when its last one failed. */
export const levelsShowHowTheirFetchStands: Formula = always(() => {
  const now = page();
  return now.mountedLevels.every(({ label, isBusy, isLoadingShown, isErrorShown, isRetryShown }) => {
    const isAwaited = awaitedLevels(now).includes(label);
    const hasFailed = now.source.failedLevels.includes(label);
    return (
      isBusy === isAwaited && (isAwaited || !isLoadingShown) && isErrorShown === hasFailed && isRetryShown === hasFailed
    );
  });
});

/** A fetch that is not aborted is the only one of its level. The level may be hidden: a collapse leaves its fetch out. */
export const eachLevelAwaitsOneFetchAtMost: Formula = always(() => {
  const levels = awaitedLevels(page());
  return new Set(levels).size === levels.length;
});

/** The level a click or a key asks to fetch again, or null. */
const retriedLevel = (before: Page, action: LastAction): string | null => {
  if (action.kind === "click" && isClickOnA(action, "retry")) return action.testId.slice("retry:".length);
  return isKey(action, KEY.Enter, KEY.Space) ? before.focusedRetryLevelLabel : null;
};

export const retrySendsOneFetchAndKeepsFocusInTheGrid: Formula = afterEachAction(page, (before, action, after) => {
  const label = retriedLevel(before, action);
  if (label === null) return true;
  return (
    after.source.sentFetchCount === before.source.sentFetchCount + 1 &&
    awaitedLevels(after).includes(label) &&
    isInGrid(after)
  );
});

/** Whatever the grid removes or redraws, focus that was in it stays in it until the user takes it to a host control. It never falls to the body. */
export const focusStaysInTheGridUntilTheUserMovesIt: Formula = afterEachAction(
  page,
  (before, action, after) =>
    !isInGrid(before) || isInGrid(after) || (isFocusMoveByUser(action) && after.focus === "host"),
);

/** The fetch an action answers or fails. */
const endedFetch = (action: LastAction) =>
  action.kind === "custom" && (action.name === ANSWER_FETCH || action.name === FAIL_FETCH)
    ? (action.arguments[0] as UnansweredFetch)
    : undefined;

const serializeMountedRows = ({ mountedLevels }: Page) => JSON.stringify(mountedLevels.flatMap(({ rows }) => rows));

/** A refresh that fails keeps the rows there were, and a fetch the grid has aborted brings none, however it ends. */
export const refusedOrAbortedFetchChangesNoRows: Formula = afterEachAction(page, (before, action, after) => {
  const fetch = endedFetch(action);
  const isRefused = action.kind === "custom" && action.name === FAIL_FETCH;
  return (
    fetch === undefined ||
    !(isRefused || fetch.isAborted) ||
    serializeMountedRows(after) === serializeMountedRows(before)
  );
});

const isAnswerAfterCollapse: Step = (before, action) => {
  const fetch = endedFetch(action);
  const isAnswer = action.kind === "custom" && action.name === ANSWER_FETCH;
  return (
    fetch !== undefined &&
    isAnswer &&
    !fetch.isAborted &&
    fetch.levelLabel in before.source.rowsByLevel &&
    !shownLevels(before).includes(fetch.levelLabel)
  );
};

const isChangeWhileFetchIsOut: Step = (before, action) =>
  action.kind === "custom" &&
  action.name === CHANGE_ROWS &&
  awaitedLevels(before).includes((action.arguments[0] as RowsCommand).levelLabel);

export const reachAnswerAfterCollapse: Formula = reached(page, isAnswerAfterCollapse);
export const reachChangeWhileFetchIsOut: Formula = reached(page, isChangeWhileFetchIsOut);
export const reachFailedRefresh: Formula = reached(page, (_before, _action, after) =>
  after.mountedLevels.some(({ isErrorShown, rows }) => isErrorShown && rows.length > 0),
);
export const reachRetryByClick: Formula = reached(
  page,
  (before, action) => action.kind === "click" && retriedLevel(before, action) !== null,
);
export const reachRetryByKey: Formula = reached(
  page,
  (before, action) => action.kind === "key" && retriedLevel(before, action) !== null,
);
/** A refresh that must leave the focus where it is. */
export const reachRefetchWithFocusOnHost: Formula = reached(
  page,
  (before, action) => before.focus === "host" && isClickOn(action, REFETCH_BUTTON),
);
/** With lines shown, so that the rows compared are of both levels. */
export const reachEveryFetchAnswered: Formula = reached(
  page,
  (_before, _action, after) =>
    awaitedLevels(after).length === 0 &&
    after.mountedLevels.some(({ label, rows }) => label !== "orders" && rows.length > 0),
);
/** By a collapse, a change of the rows or a refetch, and not by the Retry itself. */
export const reachFocusedRetryRemoved: Formula = reached(
  page,
  (before, action, after) =>
    before.focusedRetryLevelLabel !== null &&
    retriedLevel(before, action) === null &&
    !mountedLevel(after, before.focusedRetryLevelLabel)?.isRetryShown,
);
